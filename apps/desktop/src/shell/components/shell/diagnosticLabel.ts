import type {
  AgentFailureStateWire,
  AgentFailureWire,
  CloseDiagnosticWire,
  CloseStepWire,
} from "../../../ipc/appShell";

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

/**
 * The failure's name, as the Agent pane's sheet and banner head it: a few
 * words for what failed, before the sentence (`agentFailureSummary`) and the
 * detail say what happened and what to do.
 */
export function agentFailureTitle(code: AgentFailureWire): string {
  switch (code) {
    case "agent_runtime_unavailable":
      return "エージェントのランタイムに接続できない";
    case "tmux_command_failed":
      return "エージェントのランタイムが拒否";
    case "tmux_command_timed_out":
      return "エージェントのランタイムが応答しない";
    case "tmux_session_conflict":
      return "セッションの競合";
    case "agent_profile_unavailable":
      return "プロファイルを使用できない";
    case "workspace_unavailable":
      return "ワークスペースを使用できない";
    case "conversation_host_lost":
      return "会話に接続できない";
    case "conversation_protocol_mismatch":
      return "プロトコルの不一致";
    case "conversation_not_signed_in":
      return "認証に失敗";
    case "conversation_refused":
      return "CLI が起動を拒否";
    case "conversation_failed":
      return "会話が停止";
    case "conversation_release_failed":
      return "待機中の CLI が動作中";
    case "machine_sign_in":
      return "サインインが必要";
  }
}

/** Why an operation on one Agent was refused, in the words a person would use. */
export function agentFailureSummary(code: AgentFailureWire): string {
  switch (code) {
    case "agent_runtime_unavailable":
      return "エージェントのランタイムに接続できませんでした。";
    case "tmux_command_failed":
      return "エージェントのランタイムが要求を拒否しました。";
    case "tmux_command_timed_out":
      return "エージェントのランタイムが時間内に応答しませんでした。";
    case "tmux_session_conflict":
      return "このエージェントが必要とするセッションと、実際にあるセッションが一致しません。";
    case "agent_profile_unavailable":
      return "このエージェントのプロファイルは使用できません。";
    case "workspace_unavailable":
      return "このエージェントが属するワークスペースは使用できません。";
    case "conversation_host_lost":
      return "いまはこのエージェントの会話を読み取れません。";
    case "conversation_protocol_mismatch":
      return "このエージェントの出力を DevHub が読み取れなかったため、会話は入力を受け付けなくなりました。";
    case "conversation_not_signed_in":
      return "このエージェントの CLI はサインアウトしているか、サインインが拒否されました。";
    case "conversation_refused":
      return "このエージェントの CLI が起動を拒否しました。";
    case "conversation_failed":
      return "このエージェントの会話の追跡を停止しました。";
    case "conversation_release_failed":
      return "メモリを解放するために、このエージェントの待機中の CLI（またはそれが起動したもの）を停止しようとしましたが、できませんでした。";
    case "machine_sign_in":
      return "このエージェントのマシンには Tailscale SSH 経由で接続するため、接続前にサインインが必要です。";
  }
}

/**
 * What this Agent's pane and row say about the last refusal.
 *
 * One sentence, built in one place, for the same reason `closeFailureLabel`
 * is: the pane and the row must not describe one failure two ways.
 *
 * The two tmux codes are the one case where the detail *replaces* the summary
 * rather than following it. Their summaries say the runtime refused or fell
 * silent, and their details say which command it refused and what it said
 * about it — so the summary is the same sentence with the facts taken out, and
 * putting both on screen reads as a sentence that has been said twice. Every
 * other code's detail adds something the summary does not have, so every other
 * code keeps both. See `PortFailure` in `main/terminal/ports.ts` for what a
 * detail may hold.
 */
export function agentFailureLabel(failure: AgentFailureStateWire): string {
  const said = failure.detail?.trim();
  if (said === undefined || said.length === 0) {
    return agentFailureSummary(failure.code);
  }
  return failure.code === "tmux_command_failed" ||
    failure.code === "tmux_command_timed_out"
    ? said
    : `${agentFailureSummary(failure.code)} ${said}`;
}
