// The daily job and the account purge (D-24): one account can't stop the job
// for everyone, and a purge only ever removes an account that is closed and past its grace period.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { UserId } from "../src/domain/result";
import { dailyMaintenance, purgeAccount } from "../src/storage/account";
import * as confirmations from "../src/storage/confirmations";
import { newUser } from "./mcp-client";

const NOW = "2027-03-01T04:17:00.000Z";
const rows = async (t: string, col: string, id: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${t} WHERE ${col} = ?`).bind(id).first<{ n: number }>())!.n;
/** Closed `daysAgo` days before NOW with the grace period already over. */
const closeDue = (id: string, daysAgo: number) => {
  const at = new Date(Date.parse(NOW) - daysAgo * 86_400_000).toISOString();
  return env.DB.prepare("UPDATE account SET deleted_at = ?, purge_after = ? WHERE id = ?").bind(at, at, id).run();
};

describe("the daily job", () => {
  it("keeps going when one account's purge fails: later purges and the cleanup still run", async () => {
    const stuck = await newUser();
    const next = await newUser();
    await closeDue(stuck, 20); // earliest, so first in line every day
    await closeDue(next, 10);
    const live = await newUser();
    const { statement } = await confirmations.issue(env.DB, live as UserId, "account_delete", 10, "2027-02-01T00:00:00.000Z");
    await statement.run();

    // A database whose first batch (the stuck account's purge) fails, as a too-large one might.
    let batches = 0;
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch")
          return (s: D1PreparedStatement[]) => (++batches === 1 ? Promise.reject(new Error("D1 batch too large")) : target.batch(s));
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const result = await dailyMaintenance(db, NOW);

    expect(result).toMatchObject({ failed_purges: 1 });
    expect(await rows("account", "id", stuck)).toBe(1);
    expect(await rows("account", "id", next)).toBe(0);
    expect(await rows("confirmation", "user_id", live)).toBe(0);
  });
});

describe("purging an account", () => {
  it("removes nothing of an account that is open, or closed but still in its grace period", async () => {
    const open = await newUser();
    expect(await purgeAccount(env.DB, open as UserId, NOW)).toMatchObject({ account: 0, profile: 0 });
    expect(await rows("profile", "user_id", open)).toBe(1);

    const recent = await newUser();
    await env.DB.prepare("UPDATE account SET deleted_at = ?, purge_after = ? WHERE id = ?").bind(NOW, "2027-03-08T04:17:00.000Z", recent).run();
    expect(await purgeAccount(env.DB, recent as UserId, NOW)).toMatchObject({ account: 0, profile: 0 });
    expect(await rows("account", "id", recent)).toBe(1);
  });

  it("removes every row of an account that is closed and past its grace period", async () => {
    const gone = await newUser();
    await closeDue(gone, 8);
    expect(await purgeAccount(env.DB, gone as UserId, NOW)).toMatchObject({ account: 1, profile: 1 });
    expect(await rows("profile", "user_id", gone)).toBe(0);
  });
});
