// What a lifter still has to set up (D-29): the profile, whether a program is active, whether a
// starting weight has been stated and whether a workout has been finished, read together and
// handed to the pure rule in domain/profile.
import { setupState, type Setup } from "../domain/profile";
import type { UserId } from "../domain/result";
import { getProfile, type Profile } from "./profile";
import { hasActiveProgram } from "./programs";
import { hasStatedReference } from "./references";
import { hasFinishedWorkout } from "./workouts";

/** `{ setup }` to spread into a tool result while steps are open; `{}` once the lifter is set up. */
export async function setupFor(db: D1Database, userId: UserId, profile?: Profile): Promise<{ setup?: Setup }> {
  const [current, hasProgram, stated, finished] = await Promise.all([
    profile ?? getProfile(db, userId), hasActiveProgram(db, userId), hasStatedReference(db, userId), hasFinishedWorkout(db, userId),
  ]);
  const setup = setupState(current, { hasProgram, hasStatedReference: stated, hasFinishedWorkout: finished });
  return setup ? { setup } : {};
}
