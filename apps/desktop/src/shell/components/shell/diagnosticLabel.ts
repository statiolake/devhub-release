import type { CloseDiagnosticWire, CloseStepWire } from "../../../ipc/appShell";

/**
 * Why a workspace is in the state it is in.
 *
 * The same vocabulary the sidebar's inspection uses, so a reason reads the
 * same wherever it is shown.
 */
export function closeDiagnosticLabel(diagnostic: CloseDiagnosticWire): string {
  switch (diagnostic) {
    case "root_missing":
      return "ワークスペースのフォルダが見つかりません。";
    case "root_inaccessible":
      return "ワークスペースのフォルダを読み取れません。";
    case "close_agents_unknown":
      return "エージェントの停止を確認できませんでした。";
    case "close_terminal_unknown":
      return "ターミナルが閉じたことを確認できませんでした。";
    case "close_editor_unknown":
      return "エディタの未保存の変更を確認できませんでした。";
    case "close_editor_starting":
      return "エディタの起動が終わっていないため、未保存の変更を確認できませんでした。";
    case "close_editor_unresponsive":
      return "エディタが終了要求に応答しませんでした。";
    case "close_editor_vetoed":
      return "エディタに未保存の変更があります。保存または破棄してから、もう一度ワークスペースを閉じてください。";
    case "cleanup_failed":
      return "後片付けの処理が完了しませんでした。";
    case "runtime_unavailable":
      return "DevHub に必要なランタイムが使用できません。";
    case "editor_restart_exhausted":
      return "このワークスペースのエディタが停止を繰り返したため、再起動を中止しました。";
    case "editor_unavailable":
      return "このワークスペースのエディタを起動できませんでした。";
  }
}

/** What each step of a close was doing, in the words a person would use. */
function closeStepLabel(step: CloseStepWire): string {
  switch (step) {
    case "editor":
      return "エディタに終了を依頼する途中";
    case "agents":
      return "エージェントを停止する途中";
    case "terminal":
      return "ターミナルを閉じる途中";
    case "view":
      return "エディタのウィンドウを閉じる途中";
    case "worktree":
      return "ワークツリーのフォルダを削除する途中";
    case "state":
      return "DevHub の状態を保存する途中";
  }
}

/**
 * What a close that stopped has to say: the step, why it stopped, and — when
 * the thing that refused had words of its own — those words.
 *
 * One sentence, built in one place, so the row and the pane cannot describe
 * the same failure differently. Naming the step is the point — every step
 * reports the same handful of diagnostics, and "a cleanup step did not finish"
 * on its own never said which.
 *
 * The detail is the tool's own last line, carried from main rather than
 * composed here or there. `cleanup_failed` is the whole vocabulary a step has
 * for "git refused", so without it a person reading the row learned that
 * something did not finish and never learned that git had told them exactly
 * what to do about it.
 */
export function closeFailureLabel(
  step: CloseStepWire,
  diagnostic: CloseDiagnosticWire,
  detail?: string,
): string {
  const said = detail?.trim();
  return `${closeStepLabel(step)}で閉じる処理が止まりました。${closeDiagnosticLabel(diagnostic)}${said === undefined || said.length === 0 ? "" : ` ${said}`}`;
}
