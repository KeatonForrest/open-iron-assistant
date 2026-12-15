// Ledger Worker: the OAuth authorization server and its one protected resource, the MCP
// endpoint at /mcp (D-02, D-03). OAuthProvider serves discovery, registration and tokens,
// rejects /mcp requests without a token issued for this resource, and passes the grant's
// props (the userId and access generation, D-24) to the MCP handler.
import { insufficientScope, OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { allowedMacs } from "./auth/allowlist";
import { handleAuth, isKnownAppClientId, LEDGER_SCOPE, SUPPORTED_SCOPES } from "./auth/authorize";
import { createServer } from "./mcp/server";
import { accessState, dailyMaintenance, parseGrant } from "./storage/account";

const DAY = 86_400;

function buildProvider(origin: string) {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: {
      async fetch(request, env, ctx) {
        const auth = (ctx as unknown as { auth: { scope: string[] } }).auth;
        if (!auth.scope.includes(LEDGER_SCOPE)) return insufficientScope(auth as never, [LEDGER_SCOPE]);
        const userId = (ctx.props as { userId?: string } | undefined)?.userId;
        const helpers = (env as unknown as { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER;
        /** Revoke the user's grants that `which` picks (all by default), page by page. */
        const revokeGrants = async (id: string, which: (generation: unknown) => boolean = () => true) => {
          let cursor: string | undefined;
          do {
            const page = await helpers.listUserGrants(id, { cursor });
            await Promise.all(page.items.filter((g) => which(g.metadata?.generation)).map((g) => helpers.revokeGrant(g.id, id)));
            cursor = page.cursor;
          } while (cursor);
        };
        const revokeAccess = (id: string) => revokeGrants(id);
        const ended = () => new Response(null, { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token", error_description="Access to Lifters Ledger has ended"' } });
        const quietly = async (revoke: Promise<void>) => {
          try {
            await revoke;
          } catch (err) {
            console.error("revoke_on_refusal_failed", err instanceof Error ? err.message : String(err));
          }
        };
        if (!userId) return new Response(null, { status: 401 });
        // A grant from before access generations: refused, and its kind is cleared (D-24).
        const grant = parseGrant(ctx.props);
        if (!grant) {
          await quietly(revokeGrants(userId, (generation) => !Number.isSafeInteger(generation)));
          return ended();
        }

        // Still invited, not deleted, and issued since the last closure? Checked on every request,
        // so removing an email from ALLOWED_EMAILS cuts access off now, not when a refresh token
        // eventually lapses (D-17). The grants are revoked before we answer, so a refresh can't
        // get back in. An outdated grant (D-24) is revoked alone: the lifter's current apps stay.
        const macs = await allowedMacs(env);
        const access = await accessState(env.DB, grant, macs);
        if (access !== "ok") {
          await quietly(access === "ended" ? revokeGrants(userId, (generation) => generation === grant.generation) : revokeAccess(userId));
          return ended();
        }
        if (!(await env.USER_LIMITER.limit({ key: userId })).success) return tooMany();
        if (await isBatch(request)) return batchRefused();

        const mcp = createMcpHandler(() => createServer({ db: env.DB, now: () => new Date().toISOString(), revokeAccess, allowedMacs: macs }), {
          authContext: { props: grant },
          allowedHostnames: [new URL(origin).hostname],
        });
        return mcp(request, env, ctx);
      },
    },
    defaultHandler: { fetch: (request, env) => handleAuth(request, env as never) },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register", // DCR stays on as the fallback (D-02)
    clientRegistrationTTL: 90 * DAY, // unused self-registrations expire instead of piling up in KV (D-17)
    clientIdMetadataDocumentEnabled: true, // CIMD first (D-02)
    // A last-good copy (OAUTH_KV, 24 h) only for known AI apps: anyone can send a new web-address
    // client_id, and each would otherwise cost a KV write (D-24).
    clientIdMetadataDocumentFallback: { eligible: isKnownAppClientId },
    scopesSupported: SUPPORTED_SCOPES,
    requiredScopes: [LEDGER_SCOPE],
    resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: "Lifters Ledger" },
    accessTokenTTL: 15 * 60, // spec §13 proposes 15 minutes; clients refresh
    refreshTokenTTL: 30 * DAY,
    refreshTokenIdleTTL: 30 * DAY, // each refresh slides expiry, so active lifters never reconnect (D-02)
  });
}

/**
 * One counted request carries one message. USER_LIMITER counts HTTP requests, and a JSON-RPC
 * batch (an array body, allowed only by MCP 2025-03-26) would start up to 100 tool calls for one
 * count. MCP 2025-06-18 dropped batching, the SDK clients never send one, and the hosts speak
 * 2025-06-18 or later, so a batch is refused rather than counted per message (D-24).
 * Only the first non-blank byte of the body is read, from a copy the MCP handler never sees.
 */
async function isBatch(request: Request): Promise<boolean> {
  if (request.method !== "POST" || !request.body) return false;
  const reader = request.clone().body!.getReader();
  // What the SDK's parser skips before the JSON: a UTF-8 byte-order mark at the very start (its
  // TextDecoder drops it), then JSON's four blanks. The mark may arrive split across chunks.
  const BOM = [0xef, 0xbb, 0xbf];
  let seen = 0;
  let bom = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return false;
      for (const b of value as Uint8Array) {
        const at = seen++;
        if (at === bom && bom < BOM.length && b === BOM[bom]) {
          bom++;
          continue;
        }
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
        return b === 0x5b; // "["
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

const batchRefused = () =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Lifters Ledger takes one message per request. Send each JSON-RPC message on its own." } },
    { status: 400 },
  );

const tooMany = () => new Response("Too many requests. Wait a minute and try again.", { status: 429, headers: { "retry-after": "60" } });
const tooManyApps = () => new Response("Too many new apps are connecting right now. Wait a minute and try again.", { status: 429, headers: { "retry-after": "60" } });

/**
 * Per-IP limits on the unauthenticated pages that write to KV (D-17). Skipped when there's no
 * client IP (local tests). At /oauth/token, AI apps refresh from shared servers, so a known app
 * (a self-registered client, or a published identity on a known app's host) is never limited
 * there. Any other published identity makes Lifters Ledger fetch a web address the caller chose,
 * so it gets the sign-in pages' budget, 30 a minute per IP, under its own key (D-24).
 */
async function ipLimited(request: Request, env: Env): Promise<Response | null> {
  const address = request.headers.get("cf-connecting-ip");
  if (!address) return null;
  const ip = clientNetwork(address);
  const path = new URL(request.url).pathname;
  const refused = async (limiter: RateLimit, key: string) => !(await limiter.limit({ key })).success;
  if (path === "/oauth/token") return !(await knownTokenClient(request)) && (await refused(env.AUTH_LIMITER, `token:${ip}`)) ? tooMany() : null;
  if (path === "/oauth/register") return (await refused(env.REGISTER_LIMITER, ip)) ? tooMany() : null;
  if (path === "/authorize" || path === "/callback") return (await refused(env.AUTH_LIMITER, ip)) ? tooMany() : null;
  return null;
}

/**
 * The limiter key for a client address. An IPv4 address is one key. An IPv6 address counts as its
 * /64 network, the usual smallest block one customer is given, so a caller can't get a fresh
 * allowance for every address in it (D-17, D-46).
 */
function clientNetwork(address: string): string {
  if (!address.includes(":")) return address;
  const [head = "", tail = ""] = address.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = address.includes("::") && tail ? tail.split(":") : [];
  const groups = address.includes("::") ? [...front, ...Array(8 - front.length - back.length).fill("0"), ...back] : front;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** The largest self-registration accepted, in bytes. Real apps send a few hundred (D-46). */
const MAX_REGISTRATION_BYTES = 8 * 1024;

/**
 * A self-registration with its body read in full, or a 413 when the body is larger than
 * MAX_REGISTRATION_BYTES. The declared size is not trusted: a body sent in pieces has none, so
 * the bytes are counted as they arrive and reading stops at the first one over the limit.
 */
async function boundedRegistration(request: Request): Promise<Request | Response> {
  const tooLarge = () => Response.json({ error: "invalid_request", error_description: "Client registration is too large." }, { status: 413 });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_REGISTRATION_BYTES) return tooLarge();
  if (!request.body) return request;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REGISTRATION_BYTES) {
      void reader.cancel().catch(() => {});
      return tooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return new Request(request, { body });
}

/**
 * Is this token request from a client Lifters Ledger already knows? A self-registered client's ID
 * is not a web address; a published identity is known only on a known app's host.
 *
 * The provider works out the client's name from the same request by its own rules and acts on its
 * own answer. Guessing which name it will pick is what went wrong before, so this doesn't (D-43):
 * the request is known only if it gives a name and none of the names it gives is a stranger's web
 * address.
 */
async function knownTokenClient(request: Request): Promise<boolean> {
  try {
    const names = await clientNames(request);
    return names.length > 0 && names.every((name) => !isWebAddress(name) || isKnownAppClientId(name));
  } catch {
    return false; // unreadable: treated as unknown, so limited
  }
}

/** A web address exactly as the provider reads one (URL parsing ignores case and blanks). */
const isWebAddress = (name: string) => URL.canParse(name) && new URL(name).protocol === "https:";

/**
 * Every client name a token request gives: each client_id field, each client assertion's issuer
 * (read here, verified later by the provider) and the HTTP Basic user. Read as the provider reads
 * them: the body as form data, an assertion's claims as UTF-8. Reads a copy of the body; the
 * provider gets the original.
 */
async function clientNames(request: Request): Promise<string[]> {
  const form = await request.clone().formData();
  const text = (field: string) => form.getAll(field).filter((value): value is string => typeof value === "string" && value !== "");
  const names = text("client_id");
  for (const assertion of text("client_assertion")) {
    const claims = (assertion.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(claims.padEnd(Math.ceil(claims.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
    const iss = (JSON.parse(new TextDecoder().decode(bytes)) as { iss?: unknown }).iss;
    if (typeof iss === "string" && iss) names.push(iss);
  }
  const basic = /^basic[ \t]+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "");
  if (basic) names.push(decodeURIComponent(atob(basic[1]!).split(":")[0]!.replace(/\+/g, " ")));
  return names.filter((name) => name !== "");
}

/**
 * One origin only (D-21). The OAuth provider derives its issuer and endpoints from the request
 * URL, so a request on any other scheme or host would advertise a second issuer. Plain http on
 * the right host is redirected to https; any other host is refused. /health answers everywhere.
 */
function offOrigin(request: Request, publicOrigin: string): Response | null {
  const url = new URL(request.url);
  const want = new URL(publicOrigin);
  if (url.origin === want.origin || url.pathname === "/health") return null;
  if (url.host === want.host && url.protocol === "http:" && want.protocol === "https:")
    return Response.redirect(`${want.origin}${url.pathname}${url.search}`, 301);
  return new Response("This address doesn't serve Lifters Ledger.", { status: 421 });
}

let cached: { origin: string; provider: OAuthProvider<Env> } | undefined;

export default {
  async fetch(request, env, ctx) {
    const misdirected = offOrigin(request, env.PUBLIC_ORIGIN);
    if (misdirected) return misdirected;
    const limited = await ipLimited(request, env);
    if (limited) return limited;
    let forwarded: Request = request;
    if (request.method === "POST" && new URL(request.url).pathname === "/oauth/register") {
      const bounded = await boundedRegistration(request);
      if (bounded instanceof Response) return bounded;
      // All callers together, so many addresses can't add up to an unbounded store (D-46). Charged
      // only for a registration that could be stored. Cloudflare counts it per location.
      if (request.headers.get("cf-connecting-ip") && !(await env.REGISTER_TOTAL_LIMITER.limit({ key: "all" })).success) return tooManyApps();
      forwarded = bounded;
    }
    if (!cached || cached.origin !== env.PUBLIC_ORIGIN) cached = { origin: env.PUBLIC_ORIGIN, provider: buildProvider(env.PUBLIC_ORIGIN) };
    return cached.provider.fetch(forwarded, env, ctx);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(dailyMaintenance(env.DB, new Date().toISOString()).then((r) => console.log(JSON.stringify({ evt: "maintenance", ...r }))));
  },
} satisfies ExportedHandler<Env>;
