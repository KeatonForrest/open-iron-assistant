// The lifter's profile: unit, timezone and preferences (spec M01, M02; R6, R9).
import { GOAL_INPUTS, missingFields, normalizeGoal, parsePreferences, type Preferences } from "../domain/profile";
import { fail, type Result, type UserId } from "../domain/result";
import type { WeightUnit } from "../domain/sets";
import { asResult, commitWrite, versionConflict } from "./guarded-write";

type Db = D1Database;

export type Profile = { version: number; weight_unit: WeightUnit | null; timezone: string | null; preferences: Preferences; missing: string[] };

export async function getProfile(db: Db, userId: UserId): Promise<Profile> {
  const row = await db
    .prepare("SELECT version, weight_unit, timezone, preferences_json FROM profile WHERE user_id = ?")
    .bind(userId)
    .first<{ version: number; weight_unit: WeightUnit | null; timezone: string | null; preferences_json: string }>();
  if (!row) throw new Error("profile missing for an authenticated account");
  const profile = { version: row.version, weight_unit: row.weight_unit, timezone: row.timezone, preferences: parsePreferences(JSON.parse(row.preferences_json)) };
  return { ...profile, missing: missingFields(profile) };
}

export const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export type ProfilePatch = { weight_unit?: WeightUnit; timezone?: string; goal?: (typeof GOAL_INPUTS)[number] } & Omit<Preferences, "goal">;

export async function updateProfile(
  db: Db, userId: UserId, input: { patch: ProfilePatch; expected_version: number; operation_id: string }, now: string,
): Promise<Result<Profile>> {
  const key = { userId, tool: "profile_update", operationId: input.operation_id, payload: input, now, replayNote: "Already saved earlier; this is the original result." };
  return asResult(await commitWrite<Profile>(db, key, async () => {
    const current = await getProfile(db, userId);
    if (current.version !== input.expected_version) return versionConflict("Your profile", current.version);
    const { weight_unit, timezone, goal, ...rest } = input.patch;
    if (timezone !== undefined && !isTimeZone(timezone)) return fail("INVALID_INPUT", `Unknown timezone "${timezone}"; use an IANA name like America/Los_Angeles.`);

    const next: Profile = {
      version: current.version + 1,
      weight_unit: weight_unit ?? current.weight_unit,
      timezone: timezone ?? current.timezone,
      preferences: { ...current.preferences, ...rest, ...(goal ? { goal: normalizeGoal(goal) } : {}) },
      missing: [],
    };
    next.missing = missingFields(next);

    return {
      receipt: next,
      guarded: [
        db
          .prepare("UPDATE profile SET weight_unit = ?, timezone = ?, preferences_json = ?, version = version + 1 WHERE user_id = ? AND version = ?")
          .bind(next.weight_unit, next.timezone, JSON.stringify(next.preferences), userId, input.expected_version),
      ],
      effects: [],
      onLostRace: async () => versionConflict("Your profile", (await getProfile(db, userId)).version),
    };
  }));
}
