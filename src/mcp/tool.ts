// The one way to add an MCP tool (architecture review R8). tool() always takes the owner from the
// auth context (never from tool input), checks the account is live and still invited, logs one
// line per call, and wraps the result in the spec's envelope, so none of that can be forgotten.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { getMcpAuthContext } from "agents/mcp/server";
import { z } from "zod";
import { IMPLEMENT_KINDS } from "../domain/catalog/types";
import { equipmentItemSchema } from "../domain/profile";
import { fail, newId, type Result, type UserId } from "../domain/result";
import { accessState, parseGrant } from "../storage/account";
import type { ToolName, ToolResults } from "./results";
import { WIDGETS, type WidgetId } from "./widgets";

export type ServerDeps = {
  db: D1Database;
  now: () => string;
  /** Revoke every OAuth grant of a user, after account deletion. Absent in unit tests. */
  revokeAccess?: (userId: UserId) => Promise<void>;
  /** The current allowlist, so every tool call checks it too. Absent in unit tests, which have no allowlist. */
  allowedMacs?: ReadonlySet<string>;
};
export type ToolContext = ServerDeps & { server: McpServer };

// ---------- shared input atoms ----------

export const id = z.string().min(1).max(128);
export const opId = id.describe("Client-made unique key for this action. Reuse it when retrying the same action; new action, new key.");
export const version = z.number().int().min(1).max(2_147_483_647);
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
export const implementKinds = z.array(z.enum(IMPLEMENT_KINDS)).max(IMPLEMENT_KINDS.length);
export const equipmentList = z.array(equipmentItemSchema).max(100).describe("Equipment items, or a preset: full_commercial_gym, home_barbell_gym, dumbbells_and_bench, bodyweight_only. No preset includes nordic_bench or dip_belt: add one only if the lifter says they have it.");
export const exerciseIds = z.array(id).max(100);

export const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export const okData = <T>(data: T) => ({ ok: true as const, data, warnings: [] as string[] });

/** The spec's common output envelope, as structured content plus an equivalent text block. */
function envelope(result: Result<unknown>) {
  const body = result.ok
    ? { ok: true, schema_version: "1.0", request_id: newId("req"), data: result.data, warnings: result.warnings }
    : {
        ok: false,
        schema_version: "1.0",
        request_id: newId("req"),
        error: { code: result.code, message: result.message, retryable: false, ...(result.details ? { details: result.details } : {}) },
        warnings: [],
      };
  return { content: [{ type: "text" as const, text: JSON.stringify(body) }], structuredContent: body, isError: !result.ok };
}

/** One line per call, for the operator's own validation of a deployment: no user data, no arguments. */
const logCall = (tool: string, started: number, result: Result<unknown>) =>
  console.log(JSON.stringify({ evt: "tool", tool, ok: result.ok, code: result.ok ? null : result.code, ms: Date.now() - started }));

type Config<S extends z.ZodType> = {
  description: string;
  inputSchema: S;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  /** MCP Apps: the widget a host may render with this tool's result. The result itself is unchanged. */
  ui?: WidgetId;
};

/**
 * `name` picks the result type from `ToolResults` (results.ts): a handler that returns another shape
 * fails `pnpm typecheck`, and so does a tool with no entry there.
 */
export function tool<N extends ToolName, S extends z.ZodType>(ctx: ToolContext, name: N, config: Config<S>, handler: (userId: UserId, args: z.infer<S>) => Promise<Result<ToolResults[N]>>) {
  const { ui, ...sdkConfig } = config;
  // The SDK overloads are typed for raw shapes; our schemas are full zod objects, which it also accepts.
  // registerAppTool is registerTool plus `_meta.ui.resourceUri` (and its legacy `ui/resourceUri` alias).
  const register = (cb: never) =>
    ui
      ? registerAppTool(ctx.server, name, { ...sdkConfig, _meta: { ui: { resourceUri: WIDGETS[ui].uri } } } as never, cb)
      : ctx.server.registerTool(name, sdkConfig as never, cb);
  register((async (args: z.infer<S>) => {
    const started = Date.now();
    const finish = (result: Result<unknown>) => (logCall(name, started, result), envelope(result));
    const props = getMcpAuthContext()?.props;
    if (!props?.userId) return finish(fail("AUTH_REQUIRED", "Sign in to Lifters Ledger first."));
    // A grant from before the account's last closure (or from before generations) has ended (D-24).
    const grant = parseGrant(props);
    if (!grant) return finish(fail("AUTH_REQUIRED", "This connection to Lifters Ledger has ended. Reconnect to continue."));
    const userId = grant.userId;
    try {
      // A token can outlive its account (deleted moments ago) or its invitation: treat it as signed out.
      const access = await accessState(ctx.db, grant, ctx.allowedMacs);
      if (access === "not_allowed") return finish(fail("AUTH_REQUIRED", "Access to Lifters Ledger has ended."));
      if (access === "ended") return finish(fail("AUTH_REQUIRED", "This connection to Lifters Ledger has ended. Reconnect to continue."));
      if (access !== "ok") return finish(fail("AUTH_REQUIRED", "This Lifters Ledger account no longer exists. Reconnect to start a new one."));
      return finish(await handler(userId, args));
    } catch (err) {
      console.error("tool_error", name, err instanceof Error ? err.message : String(err));
      return finish(fail("INTERNAL_ERROR", "Something went wrong on Lifters Ledger's side. Nothing was saved unless a receipt says so; check with operation_get."));
    }
  }) as never);
}
