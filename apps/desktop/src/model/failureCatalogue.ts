/**
 * What DevHub says of each kind of failure (`AppErrorCode`): the sentence it is
 * shown as, and how it is raised as a notice. Read by `failure.ts`.
 */

import type { NoticeLevel } from "./notice.js";
import type { AppErrorCode } from "./appError.js";

/** Said after whose machine it is. */
export const NO_DEVHUB_COMMAND =
  "ターミナルでは devhub コマンドを使用できません。";

export const AGENT_ENDED = "エージェントが終了しました";

export const STATE_NOT_SAVED =
  "ワークスペースとエージェントの状態を保存できませんでした";

/**
 * The sentence each failure is shown as.
 *
 * It lives with the code rather than with whoever raises one, because the
 * same failure has to read the same way wherever it is drawn — the page's
 * error area, a Surface that failed, a log line. A raising site that writes
 * its own words is how one condition ends up with two names.
 */
export const APP_ERROR_SUMMARY: Readonly<Record<AppErrorCode, string>> = {
  invalid_intent: "その操作は今は使用できません。",
  // The refusal's own sentence (`Refusal.shown`) says why and what to do.
  request_refused: "その操作はできません。",
  // Titled by what was being done (`errorWire`'s `what`).
  operation_failed: "処理を完了できませんでした。",
  unknown_context: "選択していた項目はもうありません。",
  workspace_unavailable: "ワークスペースを使用できません。",
  workspace_closing: "ワークスペースは閉じている途中です。",
  workspace_close_failed: "ワークスペースを正常に閉じられませんでした。",
  operation_pending: "前の操作がまだ進行中です。",
  operation_timed_out: "要求された操作が完了しませんでした。",
  // Raised with why in the title and what to do as its detail
  // (`stateNotSaved`, `model/failure.ts`).
  persistence_degraded: `${STATE_NOT_SAVED}。`,
  // All that is said of a failure nobody worded: that it is DevHub's own.
  unexpected_failure:
    "DevHub の中で問題が起きたため、処理を完了できませんでした。",
  settings_refused: "DevHub の設定ファイルを使用できませんでした。",
  file_not_found: "ファイルが見つかりません。",
  color_theme_unavailable:
    "DevHub の設定で指定したカラーテーマが使用できないため、DevHub 標準のテーマを適用しています。",
  agent_not_connected: "エージェントの画面を表示できません。",
  agent_exited: `${AGENT_ENDED}。`,
  agent_runtime_unavailable: "エージェントを実行できません。",
  agent_profile_unavailable:
    "このプロファイルからエージェントを起動できませんでした。",
  agent_attach_timed_out: "エージェントの画面を時間内に表示できませんでした。",
  conversation_not_resumable: "このセッションを続けられません。",
  conversation_refused: "エージェントの会話ではその操作はできません。",
  conversation_stopped: "エージェントの会話が停止しました。",
  sessions_unreadable: "エージェントのセッションを読み込めませんでした。",
  machine_unavailable: "マシンを使用できません。",
  machine_timed_out: "マシンが時間内に応答しませんでした。",
  machine_command_failed: "マシンが DevHub の要求を実行できませんでした。",
  machine_sign_in_failed: "マシンに接続するには、再サインインが必要です。",
  operation_cancelled: "リクエストはキャンセルされました。",
  file_unreadable: "必要なファイルまたはフォルダを使えませんでした。",
  github_unavailable: "GitHub から取得できませんでした。",
  agent_action_empty: "この Agent Action には送る内容がありません。",
  git_fetch_failed: "リモートから最新の変更を取得できませんでした。",
  // It names no host, because the detail does: one workspace's close can
  // leave things behind on exactly one machine, and which one is the fact
  // worth carrying rather than repeating in two places.
  workspace_sessions_left_running:
    "ワークスペースは閉じましたが、接続できなかったマシンでターミナルがまだ動いています。",
  // Three sentences rather than one, because they are three different things
  // to do next. "The agent runtime is unavailable" was said for all of them,
  // which sent the reader to look at a tmux that was answering perfectly.
  tmux_command_failed: "ターミナルが操作を受け付けませんでした。",
  tmux_command_timed_out: "ターミナルが時間内に応答しませんでした。",
  tmux_session_conflict: "ターミナルの状態が DevHub の記録と一致しません。",
  terminal_socket_path_too_long:
    "DevHub のデータフォルダのパスが長すぎるため、ターミナルを起動できません。",
  terminal_socket_unusable: "ターミナルを起動できません。",
  terminal_launcher_unavailable: `このマシンの${NO_DEVHUB_COMMAND}`,
  api_billing_switched: "Claude エージェントの課金方法が変わりました。",
  state_migrated:
    "このバージョン向けに保存済みのワークスペースを更新しました。",
  input_source_unavailable: "入力ソースを切り替えられませんでした。",
  usage_unreadable: "CLI の使用上限を読み込めませんでした。",
  closed_not_reopened: "閉じたものを元に戻せませんでした。",
  container_unavailable: "そのコンテナを使用できませんでした。",
  link_unavailable: "DevHub リンクを開けませんでした。",
  file_not_opened: "このファイルはブラウザで開きません。",
};

/**
 * How each failure is raised as a notice, where it is not the plain case
 * (an error whose detail is the raiser's sentence to the person). Decided
 * here, by the code, never where one is raised:
 *
 * - `level`: `info` where nothing failed: an answer to what the person just
 *   did, or a fact to know.
 * - `raw`: the detail the raiser gives is the program's or the operating
 *   system's own words, so it is the technical detail (journaled, copied by
 *   「詳細をコピー」), never the sentence.
 * - `advice`: the one thing to do, drawn as the detail (after the raiser's
 *   own, when that is drawn).
 */
export interface AppErrorNotice {
  readonly level?: NoticeLevel;
  readonly raw?: true;
  readonly advice?: string;
}

export const APP_ERROR_NOTICE: Readonly<
  Partial<Record<AppErrorCode, AppErrorNotice>>
> = {
  // An answer to a key or a command that does nothing now: one line.
  invalid_intent: { level: "info", raw: true },
  // A refusal is an answer to what the person just did, in their words.
  request_refused: { level: "info" },
  unknown_context: { level: "info", raw: true },
  operation_pending: { level: "info", raw: true },
  workspace_closing: { level: "info", raw: true },
  state_migrated: { level: "info", raw: true },
  usage_unreadable: { level: "info" },
  // Facts to know: nothing failed.
  api_billing_switched: { level: "info" },
  machine_sign_in_failed: { level: "info" },
  // How it ended, or what DevHub could not do after, in the program's words.
  agent_exited: { raw: true },
  unexpected_failure: { raw: true },
  agent_not_connected: {
    raw: true,
    advice: "少し待ってから、もう一度エージェントを開いてください。",
  },
  agent_attach_timed_out: {
    raw: true,
    advice: "もう一度エージェントを開いてください。",
  },
  agent_runtime_unavailable: {
    advice: "マシンに接続できることを確認して、もう一度試してください。",
  },
  tmux_command_failed: { advice: "もう一度試してください。" },
  tmux_command_timed_out: {
    advice: "マシンへの接続を確認して、もう一度試してください。",
  },
  tmux_session_conflict: {
    advice: "ワークスペースを閉じて、開き直してください。",
  },
  terminal_socket_path_too_long: {
    advice: "より短いパスのフォルダを使って DevHub を起動してください。",
  },
  terminal_socket_unusable: {
    advice: "DevHub を再起動してください。",
  },
};
