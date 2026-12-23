/**
 * The words a failure about one Agent is said in, wherever it is said: its
 * page's notice (`agentFailureNotice.ts`) and its Sidebar row. One
 * vocabulary, in one place.
 */

import type { AgentFailure, AgentFailureCode } from "./agentFailure.js";

/**
 * No host could be started in the place of an Agent's, which cannot start
 * its CLI again itself (`main/shell/agentConversations.ts`, `#replaceHost`): what
 * happened to the Agent, whoever needed the CLI started (Restart Session, a
 * rewind, `/resume`, a message that wakes it, the idle sleep, a move to
 * another account). Said once, here, for all of them.
 */
export function hostNotReplacedSummary(name: string): string {
  return `「${name}」の CLI を起動し直せませんでした。`;
}

/** What the person can do about it (`hostNotReplacedSummary`). */
export const HOST_NOT_REPLACED_ADVICE =
  "このエージェントを閉じて、新しいエージェントの「セッションを再開」から同じ会話を続けられます。";

/**
 * The failure's name, as its page's notice heads it: a few words
 * for what failed, before the sentence (`agentFailureSummary`) and the
 * detail say what happened and what to do.
 */
export function agentFailureTitle(code: AgentFailureCode): string {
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
    case "request_refused":
      return "操作を取りやめた";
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
    case "conversation_not_moved":
      return "会話の表示に移せない";
    case "machine_sign_in":
      return "サインインが必要";
    case "not_started":
      return "起動していない";
  }
}

/** Why an operation on one Agent was refused, in the words a person would use. */
export function agentFailureSummary(code: AgentFailureCode): string {
  switch (code) {
    case "agent_runtime_unavailable":
      return "このエージェントのターミナルに接続できませんでした。";
    case "tmux_command_failed":
      return "このエージェントのターミナルが操作を受け付けませんでした。";
    case "tmux_command_timed_out":
      return "このエージェントのターミナルが時間内に応答しませんでした。";
    case "tmux_session_conflict":
      return "このエージェントのセッションが、DevHub の記録と一致しません。";
    case "agent_profile_unavailable":
      return "このエージェントのプロファイルは使用できません。";
    case "workspace_unavailable":
      return "このエージェントが属するワークスペースは使用できません。";
    case "request_refused":
      return "このエージェントの操作を取りやめました。";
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
    case "conversation_not_moved":
      return "このエージェントは DevHub の前のバージョンがターミナルで始めたもので、会話の表示に移せませんでした。CLI はそのまま動いていますが、DevHub からは見えません。";
    case "machine_sign_in":
      return "このエージェントのマシンには Tailscale SSH 経由で接続するため、接続前にサインインが必要です。";
    case "not_started":
      return "このエージェントは、前回 DevHub を終了するまでに起動していませんでした。再試行すると起動し、待っているメッセージはそのあと送信します。";
  }
}

/** What the person is told of why, where it is more than `agentFailureSummary`. */
export function agentFailureSaid(failure: AgentFailure): string | undefined {
  const said = failure.reason?.shown.trim();
  return said === undefined ||
    said === "" ||
    said === agentFailureSummary(failure.code)
    ? undefined
    : said;
}

/**
 * What this Agent's Sidebar row says about the last refusal.
 *
 * One sentence, built in one place, for the same reason `closeFailureLabel`
 * is: the row and the page's notice must not describe one failure two ways.
 *
 * The two tmux codes are the one case where the reason *replaces* the summary
 * rather than following it. Their summaries say the runtime refused or fell
 * silent, and their reasons say which command it refused and what it said
 * about it — so the summary is the same sentence with the facts taken out, and
 * putting both on screen reads as a sentence that has been said twice. Every
 * other code's reason adds something the summary does not have, so every other
 * code keeps both. See `PortFailure` in `main/terminal/ports.ts` for what a
 * reason may hold.
 */
export function agentFailureLabel(failure: AgentFailure): string {
  const said = agentFailureSaid(failure);
  if (said === undefined) return agentFailureSummary(failure.code);
  return failure.code === "tmux_command_failed" ||
    failure.code === "tmux_command_timed_out"
    ? said
    : `${agentFailureSummary(failure.code)}${said}`;
}
