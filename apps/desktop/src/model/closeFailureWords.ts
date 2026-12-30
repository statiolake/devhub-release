import { UNSAVED_FILES } from "./editorSession.js";
import type { CloseFailure, CloseStep, DiagnosticCode } from "./close.js";

/** Why a Workspace is in the state it is in: one sentence, wherever it is shown. */
export function closeDiagnosticLabel(diagnostic: DiagnosticCode): string {
  switch (diagnostic) {
    case "root_missing":
      return "ワークスペースのフォルダが見つかりません。";
    case "root_inaccessible":
      return "ワークスペースのフォルダを読み取れません。";
    case "close_agents_unknown":
      return "エージェントの状態を確認できませんでした。";
    case "close_terminal_unknown":
      return "ターミナルの状態を確認できませんでした。";
    case "close_editor_unresponsive":
      return "エディタが応答しませんでした。";
    case "close_commits_unknown":
      return "コミットがブランチに残っているか確認できませんでした。";
    case "cleanup_failed":
      return "後片付けの処理が完了しませんでした。";
    case "runtime_unavailable":
      return "DevHub に必要なランタイムが使用できません。";
  }
}

/**
 * A diagnostic, and the words of what refused, where it had any.
 * `cleanup_failed` says only that a step did not finish, so there they stand
 * in its place.
 */
export function closeWhy(diagnostic: DiagnosticCode, detail = ""): string {
  const said = detail.trim();
  return [
    ...(diagnostic === "cleanup_failed" && said !== ""
      ? []
      : [closeDiagnosticLabel(diagnostic)]),
    ...(said === "" ? [] : [said]),
  ].join(" ");
}

function closeStepLabel(step: CloseStep): string {
  switch (step) {
    case "editor":
      return `${UNSAVED_FILES}を保存する途中`;
    case "agents":
      return "エージェントを閉じる途中";
    case "terminal":
      return "ターミナルを閉じる途中";
    case "worktree":
      return "ワークツリーのフォルダを削除する途中";
    case "state":
      return "DevHub の状態を保存する途中";
  }
}

/**
 * What a close that stopped has to say, built once for the row, the pane and
 * the notice. It names the step, because every step reports the same handful of
 * diagnostics.
 */
export function closeFailureLabel({
  step,
  diagnostic,
  detail,
}: CloseFailure): string {
  return `${closeStepLabel(step)}で閉じる処理が止まりました。${closeWhy(diagnostic, detail)}`;
}
