// A grant from before an account closure stays dead after the lifter restores the account,
// whatever happened to it in KV (D-24).
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserId } from "../src/domain/result";
import { deleteAccount, parseGrant, previewDeletion } from "../src/storage/account";
import { connect } from "./mcp-client";
import { googleClaims, mcpPost, refresh, signIn, startConnect } from "./oauth-helpers";

afterEach(() => vi.restoreAllMocks());

const list = (token: string) => mcpPost(token, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

describe("restoring an account does not revive grants from before the closure", () => {
  it("refuses an old app's grant that survived a failed revocation, while the new sign-in works", async () => {
    const claims = googleClaims();
    const a = await signIn(claims);
    expect((await list(a.tokens.access_token)).status).toBe(200);

    // Close the account the way account_delete does, with the KV revocation failing.
    const now = new Date().toISOString();
    const { data: preview } = (await previewDeletion(env.DB, a.userId as UserId, now)) as { data: { confirmation_token: string } };
    const closed = await deleteAccount(env.DB, a.userId as UserId, { confirmation_token: preview.confirmation_token }, now, async () => {
      throw new Error("KV unavailable");
    });
    expect(closed).toMatchObject({ ok: true, data: { access_revoked: false } });

    // The lifter signs in again through another app inside the grace period: the account reopens.
    const b = await signIn(claims, await startConnect());
    expect(b.userId).toBe(a.userId);
    expect((await list(b.tokens.access_token)).status).toBe(200);

    // The old app refreshes quietly, then calls a tool: Lifters Ledger refuses it.
    // KV still holds the old grant (its revocation failed), so the refresh itself succeeds.
    const refreshed = await refresh(a.clientId, a.tokens.refresh_token);
    expect(refreshed.status).toBe(200);
    const again = (await refreshed.json()) as { access_token: string; refresh_token: string };
    const res = await list(again.access_token);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("invalid_token");
    // That refusal revoked the outdated grant, so it can't refresh again.
    expect((await refresh(a.clientId, again.refresh_token)).status).toBe(400);
    // The new app is untouched by that refusal.
    expect((await list(b.tokens.access_token)).status).toBe(200);
  });

  it("refuses a grant that carries no access generation (one issued before generations existed)", async () => {
    const { userId } = await signIn();
    const c = await connect(userId, undefined, undefined, { userId });
    const r = await c.call("profile_get");
    expect(r).toMatchObject({ ok: false, error: { code: "AUTH_REQUIRED" } });
    await c.close();
    expect(parseGrant({ userId })).toBeNull();
    expect(parseGrant({ userId, generation: "1" })).toBeNull();
    expect(parseGrant({ userId, generation: 2 })).toEqual({ userId, generation: 2 });
  });
});
