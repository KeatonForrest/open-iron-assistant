// Drives Ledger the way an AI client does: a real MCP client over Streamable HTTP,
// signed in as a given user. Each call returns the parsed envelope. Below that: the steps of a
// lifter's journey most tests need before their own, and a card on a scripted host.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "agents/mcp/server";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vitest";
import type { z } from "zod";
import type { EXPERIENCE_LEVELS, equipmentItemSchema, TrainingGoal } from "../src/domain/profile";
import type { ToolName, ToolResults } from "../src/mcp/results";
import { createServer } from "../src/mcp/server";
import { ensureAccount } from "../src/storage/account";
import type { ToolResult } from "../widgets/bridge";
import { createCard, type CardView, type Host } from "../widgets/controller";

/**
 * What a call returns. `data` is typed as the tool's result (src/mcp/results.ts) when the tool is
 * named in the call, so a test that reads a field the tool doesn't return fails `pnpm typecheck`.
 * A refused call has no `data`: assert `ok`, or read `error`, before relying on it.
 */
export type Envelope<T = any> = {
  ok: boolean;
  data: T;
  error?: { code: string; message: string; retryable: boolean; details?: Record<string, unknown> };
  warnings: string[];
};

let users = 0;
export const NOW = "2026-11-29T18:00:00.000Z";

/** A fresh account (and profile) per test: D1 state persists across tests in a file. */
export async function newUser(now = NOW) {
  return (await ensureAccount(env.DB, "test", `subject-${++users}-${crypto.randomUUID()}`, now)).userId;
}

/** `props` overrides what the grant carries, to test a malformed or outdated grant. */
export async function connect(userId: string | null, now: () => string = () => NOW, allowedMacs?: ReadonlySet<string>, props?: Record<string, unknown>) {
  // Like a real grant: the account and its current access generation (D-24).
  const generation = userId ? ((await env.DB.prepare("SELECT access_generation FROM account WHERE id = ?").bind(userId).first<number>("access_generation")) ?? 1) : 1;
  const handler = createMcpHandler(() => createServer({ db: env.DB, now, allowedMacs }), userId ? { authContext: { props: props ?? { userId, generation } } } : {});
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: async (url, init) => {
      const req = new Request(url, init);
      req.headers.set("host", new URL(String(url)).host);
      const ctx = createExecutionContext();
      const res = await handler(req, env, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    },
  });
  const client = new Client({ name: "ledger-test", version: "0" });
  await client.connect(transport);
  async function call<N extends ToolName>(name: N, args?: Record<string, unknown>): Promise<Envelope<ToolResults[N]>>;
  /** A name held in a variable (the sweeps): the result is untyped. */
  async function call(name: string, args?: Record<string, unknown>): Promise<Envelope>;
  async function call(name: string, args: Record<string, unknown> = {}): Promise<Envelope> {
    const r = await client.callTool({ name, arguments: args });
    return r.structuredContent as Envelope;
  }
  return { client, call, close: () => client.close() };
}

let ops = 0;
export const op = () => `op_${++ops}_${crypto.randomUUID().slice(0, 8)}`;

/** A user with unit and timezone set, ready to log. */
export async function readyUser(unit: "lb" | "kg" = "lb") {
  const userId = await newUser();
  const c = await connect(userId);
  await c.call("profile_update", { patch: { weight_unit: unit, timezone: "America/Los_Angeles" }, expected_version: 1, operation_id: op() });
  return { userId, ...c };
}

export const lb = (value: number | null, basis = "total_external") => ({ value, unit: "lb", basis });
export const working = (reps: number, load: object, rir: number | null = 2) => ({ set_type: "working", reps, load, rir, completed: true });

// ---------- A lifter's journey ----------
// A lifter who has said what they train with, agreed to a program, and perhaps started a workout.
// Each helper is told what the plan is made from and defaults none of it, so a test still states
// what its assertions depend on.

export type Lifter = Awaited<ReturnType<typeof readyUser>>;

/** What a program is made from. Days and equipment are always stated; the rest only where a test depends on it. */
export type Training = {
  days: number;
  /** Saved to the profile, as setup does, so it also decides which alternatives are offered. */
  equipment: z.infer<typeof equipmentItemSchema>[];
  /** Saved to the profile. */
  experience?: (typeof EXPERIENCE_LEVELS)[number];
  /** Saved to the profile. */
  goal?: TrainingGoal;
  /** The workout length the lifter asked for with this plan. */
  minutes?: number;
};

/**
 * The lifter reviews a generated plan and agrees to it: program_preview, then program_activate with
 * what the preview returned. `generate` is program_preview's own input. For a test about the
 * handshake itself (a stale preview, a wrong token), make the two calls in the test.
 */
export async function agreeToProgram(u: Pick<Lifter, "call">, generate: { days_per_week: number } & Record<string, unknown>) {
  const preview = await u.call("program_preview", { operation_id: op(), generate });
  expect(preview.ok, JSON.stringify(preview.error)).toBe(true);
  const { preview_id, confirmation_token, expected_active_version_id } = preview.data;
  const activated = await u.call("program_activate", { preview_id, confirmation_token, expected_active_version_id, operation_id: op() });
  expect(activated.ok, JSON.stringify(activated.error)).toBe(true);
  return { preview: preview.data, program: activated.data };
}

/** A lifter with an active program: what they train with saved to the profile, then a plan for `days` a week agreed to. */
export async function lifterWithProgram({ days, minutes, ...about }: Training) {
  const u = await readyUser();
  const saved = await u.call("profile_update", { patch: about, expected_version: 2, operation_id: op() });
  expect(saved.ok, JSON.stringify(saved.error)).toBe(true);
  return { ...u, ...(await agreeToProgram(u, { days_per_week: days, ...(minutes === undefined ? {} : { session_minutes: minutes }) })) };
}

/** A lifter mid-workout: the first workout of their program started, with nothing logged yet. */
export async function lifterMidWorkout(training: Training) {
  const u = await lifterWithProgram(training);
  const started = await u.call("workout_start", { template_id: u.program.templates[0].template_id, operation_id: op() });
  expect(started.ok, JSON.stringify(started.error)).toBe(true);
  const sessionId = started.data.session_id;
  /** The workout as it is stored now. */
  const stored = async () => (await u.call("workout_history", { session_id: sessionId, limit: 1 })).data.sessions[0];
  return { ...u, sessionId, version: started.data.version, exercises: started.data.exercises!, stored };
}

// ---------- A card on a scripted host ----------

type Args = Record<string, unknown>;

/** What a host relays for a tool call to the real server: the tool's raw result, not the parsed envelope. */
export const relay = (u: Pick<Lifter, "client">) => (name: string, args: Args = {}) => u.client.callTool({ name, arguments: args }) as Promise<ToolResult>;

/**
 * A card connected to a host whose tools/call is `callTool`: `relay(u)` for the real server, or a
 * test's own script. Everything the card did is recorded: each view it drew, each tool it called,
 * each note to the model and each announcement. `updates: false` is a host that takes no notes for
 * the model; `tool` is the tool the host says the card was opened for.
 */
export function cardOn(callTool: (name: string, args: Args) => Promise<ToolResult>, host: { updates?: boolean; tool?: string } = {}) {
  const calls: { name: string; args: Args }[] = [];
  const told: unknown[] = [];
  const said: string[] = [];
  const views: CardView[] = [];
  const port: Host = {
    callTool: (name, args = {}) => { calls.push({ name, args }); return callTool(name, args); },
    updateModelContext: async (update) => { told.push(update.structuredContent); },
    hostCapabilities: host.updates === false ? {} : { updateModelContext: { text: {}, structuredContent: {} } },
    hostContext: host.tool ? { toolInfo: { tool: { name: host.tool } } } : {},
  };
  const card = createCard(port, { render: (v) => views.push(v), announce: (text) => said.push(text) });
  return {
    card, calls, told, said, views,
    get view() { return views.at(-1)!; },
    sent: (name: string) => calls.filter((c) => c.name === name).map((c) => c.args),
    /** The first read of the workout behind a saved card has finished. */
    read: () => vi.waitFor(() => expect(views.at(-1)?.reading).toBe(false)),
  };
}
