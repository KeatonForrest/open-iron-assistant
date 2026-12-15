// What every tool returns in `data`, by tool name: the one place a result's shape has a name.
// tool() (tool.ts) takes a handler's result type from here, so a handler that returns another shape,
// or a tool with no entry, fails `pnpm typecheck`. The cards' own read-shapes (widgets/model.ts) and
// the test client's typed calls (test/mcp-client.ts) are checked against the same entries.
//
// A result put together in the MCP layer is named after the function that builds it, in its tool
// file; one that is a storage receipt as it stands is named by that receipt. Types only: nothing here
// runs, so the tool files can import tool.ts while this file imports their types.
import type { DeletionPreview, DeletionReceipt } from "../storage/account";
import type { AccountExport } from "../storage/export";
import type { ActivateReceipt } from "../storage/programs";
import type { ReferenceReceipt } from "../storage/references";
import type { CorrectReceipt, HistoryPage, LogReceipt } from "../storage/workouts";
import type { AlternativesView, ExerciseView, SearchView } from "./tools/exercises";
import type { ProfileView } from "./tools/profile";
import type { PreviewView, ProgramGetView } from "./tools/programs";
import type { FinishView, NextView, OperationView, StartView, SummaryView, SwapView } from "./tools/workouts";

export type ToolResults = {
  profile_get: ProfileView;
  profile_update: ProfileView;
  reference_set: ReferenceReceipt;
  exercise_search: SearchView;
  exercise_get: ExerciseView;
  exercise_substitute: AlternativesView;
  program_preview: PreviewView;
  program_activate: ActivateReceipt;
  program_get: ProgramGetView;
  workout_get_next: NextView;
  workout_start: StartView;
  workout_log_sets: LogReceipt;
  workout_correct_set: CorrectReceipt;
  workout_swap_exercise: SwapView;
  workout_complete: FinishView;
  workout_history: HistoryPage;
  training_summary: SummaryView;
  operation_get: OperationView;
  account_export: AccountExport;
  account_delete_preview: DeletionPreview;
  account_delete: DeletionReceipt;
};
export type ToolName = keyof ToolResults;
