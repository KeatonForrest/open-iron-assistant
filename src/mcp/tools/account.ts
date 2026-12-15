// MCP tools: account_export, account_delete_preview, account_delete (spec A27, A28; D-09, D-17).
import { z } from "zod";
import * as account from "../../storage/account";
import { exportAccount } from "../../storage/export";
import { opId, READ, tool, WRITE, type ToolContext } from "../tool";

export function registerAccountTools(ctx: ToolContext) {
  const { db, now, revokeAccess } = ctx;

  tool(ctx, "account_export",
    {
      description:
        "Everything Lifters Ledger stores for this user, in original units with every correction: profile, programs, workouts, sets and revision history. Read-only. " +
        "Workouts come 50 at a time: follow next_cursor until it is null.",
      inputSchema: z.object({ cursor: z.string().min(1).max(16).optional() }).strict(),
      annotations: READ,
    },
    (userId, { cursor }) => exportAccount(db, userId, now(), cursor),
  );

  tool(ctx, "account_delete_preview",
    {
      description:
        "First step of deleting the user's Lifters Ledger account. Returns what would be deleted and a 10-minute confirmation_token. Deletes nothing. " +
        "Show the counts and get explicit confirmation before account_delete.",
      inputSchema: z.object({}).strict(),
      annotations: { ...WRITE, idempotentHint: false },
    },
    (userId) => account.previewDeletion(db, userId, now()),
  );

  tool(ctx, "account_delete",
    {
      description:
        "Delete the user's Lifters Ledger account and all their training data, and disconnect every AI client. Only after account_delete_preview and the user's explicit " +
        "confirmation. Data is purged for good after 7 days; signing in to Lifters Ledger again before then restores it.",
      inputSchema: z.object({ confirmation_token: z.string().min(1).max(200), operation_id: opId }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    (userId, args) => account.deleteAccount(db, userId, args, now(), revokeAccess),
  );
}
