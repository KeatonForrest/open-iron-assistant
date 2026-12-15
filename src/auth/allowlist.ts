// The invite allowlist, enforced at sign-in and on every MCP request (D-05, D-17). Accounts keep
// only HMAC(ALLOWLIST_KEY, email), so removing an email from ALLOWED_EMAILS cuts that person off
// immediately without Ledger ever storing an email address.

const normalize = (email: string) => email.trim().toLowerCase();
const listed = (env: Pick<Env, "ALLOWED_EMAILS">) => env.ALLOWED_EMAILS.split(",").map(normalize).filter(Boolean);

export const isAllowed = (env: Pick<Env, "ALLOWED_EMAILS">, email: string) => listed(env).includes(normalize(email));

export async function allowlistMac(key: string, email: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(normalize(email))));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let cache: { source: string; macs: Promise<Set<string>> } | undefined;
/** MACs of everyone currently allowed; recomputed whenever the secret or the list changes. */
export function allowedMacs(env: Pick<Env, "ALLOWED_EMAILS" | "ALLOWLIST_KEY">): Promise<Set<string>> {
  const source = `${env.ALLOWLIST_KEY}\n${env.ALLOWED_EMAILS}`;
  if (cache?.source !== source) cache = { source, macs: Promise.all(listed(env).map((e) => allowlistMac(env.ALLOWLIST_KEY, e))).then((m) => new Set(m)) };
  return cache.macs;
}
