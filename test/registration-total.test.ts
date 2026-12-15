// The total of self-registrations from all callers together (D-46): 30 a minute on a limiter of its
// own, charged only for a registration that could be stored (a POST within the size limit), so
// oversized or wrong-method requests can't use it up for everyone. Kept alone in this file so the
// limiter starts unused and the bound can be asserted.
import { describe, expect, it } from "vitest";
import { REDIRECT, worker } from "./oauth-helpers";

const IN_TOTAL = "Too many new apps are connecting right now. Wait a minute and try again.";
const TOTAL = 30;
let next = 0;
/** A fresh address each time, so the per-address limit never decides. */
const address = () => `198.18.${Math.floor(next / 250)}.${(next++ % 250) + 1}`;
const register = (body: string, method = "POST") =>
  worker("/oauth/register", { method, headers: { "content-type": "application/json", "cf-connecting-ip": address() }, ...(method === "POST" ? { body } : {}) });
const ordinary = JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });
const oversized = JSON.stringify({ client_name: "a".repeat(9 * 1024), redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });

describe("the total of self-registrations", () => {
  it("is not used up by oversized registrations or other methods, and refuses the rest at 30 a minute", async () => {
    for (let i = 0; i < 2 * TOTAL; i++) expect((await register(oversized)).status).toBe(413);
    for (let i = 0; i < 2 * TOTAL; i++) expect((await register("", "GET")).status).not.toBe(201);
    // A run this short crosses at most one window reset: the first refusal comes between request
    // TOTAL+1 and 2*TOTAL+1, and only if nothing above was counted can TOTAL pass.
    let allowed = 0;
    let refused: Response | null = null;
    while (!refused && allowed <= 2 * TOTAL) {
      const res = await register(ordinary);
      if (res.status === 429) refused = res;
      else {
        expect(res.status).toBe(201);
        allowed++;
      }
    }
    expect(refused, "never refused").not.toBeNull();
    expect(await refused!.text()).toBe(IN_TOTAL);
    expect(allowed).toBeGreaterThanOrEqual(TOTAL);
    expect(allowed).toBeLessThanOrEqual(2 * TOTAL);
  });
});
