// Ledger's sign-in routes (D-02, D-05): consent for the connecting AI client, then Google,
// then the founder-slice allowlist, then an OAuth grant whose props carry the userId and the
// account's access generation (D-24).
// Follows workers-oauth-provider's upstream-sign-in flow, which supplies the browser-bound,
// single-use consent handle and state that MCP's confused-deputy guidance requires.
import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { ensureAccount } from "../storage/account";
import { allowlistMac, isAllowed } from "./allowlist";
import { exchangeGoogleCode, GOOGLE_ISSUER, googleAuthorizeUrl, pkceChallenge, type GoogleConfig } from "./google";
import { consentPage, messagePage } from "./pages";

export const LEDGER_SCOPE = "ledger";
export const SUPPORTED_SCOPES = [LEDGER_SCOPE, "offline_access"];

type AuthEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };

const google = (env: Env): GoogleConfig => ({
  clientId: env.GOOGLE_CLIENT_ID,
  clientSecret: env.GOOGLE_CLIENT_SECRET,
  redirectUri: `${env.PUBLIC_ORIGIN}/callback`,
});

/**
 * The AI apps the closed beta knows (D-17). Self-registered (DCR) clients may only redirect to
 * these hosts or loopback, and a client identity published on one of them (CIMD) is the only kind
 * Lifters Ledger keeps a stored copy of and leaves unlimited at the token endpoint (D-24).
 */
const TRUSTED_REDIRECT_HOSTS = new Set(["claude.ai", "claude.com", "chatgpt.com", "chat.openai.com"]);
const trustedRedirect = (uri: string) => {
  try {
    const u = new URL(uri);
    return TRUSTED_REDIRECT_HOSTS.has(u.hostname) || u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  } catch {
    return false;
  }
};

/** A client identity published on a known AI app's own https host (CIMD). */
export const isKnownAppClientId = (clientId: string) => {
  try {
    const u = new URL(clientId);
    return u.protocol === "https:" && TRUSTED_REDIRECT_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
};

export async function handleAuth(request: Request, env: AuthEnv): Promise<Response> {
  const url = new URL(request.url);
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (url.pathname === "/authorize" && request.method === "GET") {
      const authRequest = await oauth.parseAuthRequest(request);
      // Self-registered clients can call themselves anything; until the beta widens, only known AI apps.
      // CIMD clients are identified by an https URL their publisher controls, so they pass.
      if (!authRequest.clientId.startsWith("https://") && !trustedRedirect(authRequest.redirectUri))
        return messagePage("This app can't connect to Lifters Ledger yet", "Lifters Ledger's beta works with Claude and ChatGPT. Nothing was connected.", 400);
      const details = await oauth.describeConsent(authRequest); // before beginConsent: a failed lookup leaves nothing stored
      const consent = await oauth.beginConsent(authRequest);
      consent.headers.set("content-type", "text/html; charset=utf-8");
      return new Response(consentPage(details, consent.handle), { headers: consent.headers });
    }

    if (url.pathname === "/authorize" && request.method === "POST") {
      // A body that isn't a form is a broken request, answered as one, not a Worker exception.
      const form = await request.formData().catch(() => null);
      if (!form) return messagePage("This sign-in link didn't work", "Go back to your AI app and start connecting again.", 400);
      const handle = String(form.get("handle") ?? "");
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(request, handle, { scope: SUPPORTED_SCOPES });
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const upstream = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
      upstream.headers.set("location", googleAuthorizeUrl(google(env), upstream.state, await pkceChallenge(verifier)));
      return new Response(null, { status: 302, headers: upstream.headers });
    }

    if (url.pathname === "/callback" && request.method === "GET") {
      const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
      const code = url.searchParams.get("code");
      if (url.searchParams.get("error") || !code) {
        headers.set("location", authorizationErrorRedirect(original, "access_denied"));
        return new Response(null, { status: 302, headers });
      }
      const now = new Date();
      const identity = await exchangeGoogleCode(google(env), code, data.verifier, Math.floor(now.getTime() / 1000));
      if ("error" in identity) {
        console.error("google_sign_in_failed", identity.error);
        return messagePage("Google sign-in didn't work", "Please go back to your AI app and try connecting again.", 502);
      }
      if (!isAllowed(env, identity.email))
        return messagePage("Lifters Ledger is invite-only for now", "This Google account isn't on the list yet. Nothing was connected.", 403);

      const grant = await ensureAccount(env.DB, GOOGLE_ISSUER, identity.sub, now.toISOString(), await allowlistMac(env.ALLOWLIST_KEY, identity.email));
      const { redirectTo } = await oauth.completeAuthorization({
        request: original,
        userId: grant.userId,
        // The generation also goes in the unencrypted metadata, so an outdated grant can be found
        // in a listing and revoked (src/index.ts).
        metadata: { generation: grant.generation },
        scope: original.scope,
        props: grant,
      });
      headers.set("location", redirectTo);
      return new Response(null, { status: 302, headers });
    }
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message = error instanceof AuthorizationError ? error.description : "This app could not be verified.";
      return messagePage("This sign-in link didn't work", `${message} Go back to your AI app and start connecting again.`, 400);
    }
    throw error;
  }

  if (url.pathname === "/health") return Response.json({ status: "ok", service: "ledger" });
  return new Response("Not found", { status: 404 });
}
