// Google as Ledger's identity step (D-02): an authorization-code flow with PKCE, asking only
// for `openid email profile`. Ledger keys the account on Google's `sub` and uses the email
// only to check the founder-slice allowlist; it never stores it.

export const GOOGLE_ISSUER = "https://accounts.google.com";
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export type GoogleConfig = { clientId: string; clientSecret: string; redirectUri: string };

export async function pkceChallenge(verifier: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(hash));
}

export function googleAuthorizeUrl(cfg: GoogleConfig, state: string, codeChallenge: string): string {
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return url.toString();
}

export type GoogleIdentity = { sub: string; email: string };

/**
 * Exchange Google's code for an ID token and read who signed in. The token comes straight from
 * Google's token endpoint over TLS in exchange for our client secret, which is the case where
 * Google's OpenID Connect docs allow skipping signature verification; issuer, audience, expiry
 * and email verification are still checked.
 */
export async function exchangeGoogleCode(cfg: GoogleConfig, code: string, verifier: string, nowSeconds: number): Promise<GoogleIdentity | { error: string }> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!res.ok) return { error: `google_token_${res.status}` };
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) return { error: "google_no_id_token" };

  let claims: { iss?: string; aud?: string; exp?: number; sub?: string; email?: string; email_verified?: boolean };
  try {
    claims = JSON.parse(new TextDecoder().decode(base64urlDecode(body.id_token.split(".")[1] ?? "")));
  } catch {
    return { error: "google_bad_id_token" };
  }
  if (claims.iss !== GOOGLE_ISSUER && claims.iss !== "accounts.google.com") return { error: "google_wrong_issuer" };
  if (claims.aud !== cfg.clientId) return { error: "google_wrong_audience" };
  if (typeof claims.exp !== "number" || claims.exp < nowSeconds) return { error: "google_token_expired" };
  if (!claims.sub || !claims.email || claims.email_verified !== true) return { error: "google_unverified_email" };
  return { sub: claims.sub, email: claims.email.toLowerCase() };
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
