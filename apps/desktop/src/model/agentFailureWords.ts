/**
 * The words a failure about one Agent is said in, wherever it is said: its
 * page's notice (`agentFailureNotice.ts`) and its Sidebar row. One
 * vocabulary, in one place.
 */

import { APP_ERROR_SUMMARY } from "./failureCatalogue.js";
import { RESUME_SESSION_LABEL } from "./noticeWords.js";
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
export const HOST_NOT_REPLACED_ADVICE = `このエージェントを閉じて、新しいエージェントの「${RESUME_SESSION_LABEL}」から同じ会話を続けられます。`;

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
    case "declined":
      return "起動していない";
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
      return `このエージェントの${APP_ERROR_SUMMARY.tmux_command_failed}`;
    case "tmux_command_timed_out":
      return `このエージェントの${APP_ERROR_SUMMARY.tmux_command_timed_out}`;
    case "tmux_session_conflict":
      return "このエージェントのセッションが、DevHub の記録と一致しません。";
    case "agent_profile_unavailable":
      return "このエージェントのプロファイルは使用できません。";
    case "workspace_unavailable":
      return "このエージェントが属するワークスペースは使用できません。";
    case "request_refused":
      return "このエージェントの操作を取りやめました。";
    case "declined":
      return "確認で許可しなかったため、このエージェントを起動していません。";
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

/**
 * The failures whose reason is the whole of it: their summaries say that the
 * runtime refused or fell silent, or that an operation was given up, and their
 * reasons say which and why, so the summary beside one says it twice.
 */
const REASON_SAYS_ALL: ReadonlySet<AgentFailureCode> = new Set([
  "tmux_command_failed",
  "tmux_command_timed_out",
  "request_refused",
  "declined",
]);

/**
 * What the person is told of a failure, a sentence of its own each: what
 * failed, then why. The Sidebar's row and the page's notice both say these,
 * so one failure is never described two ways. See `PortFailure` in
 * `main/terminal/ports.ts` for what a reason may hold.
 */
export function agentFailureSentences(
  failure: AgentFailure,
): readonly string[] {
  const summary = agentFailureSummary(failure.code);
  const said = failure.reason?.shown.trim();
  if (said === undefined || said === "" || said === summary) return [summary];
  return REASON_SAYS_ALL.has(failure.code) ? [said] : [summary, said];
}

/** The same on one line, as the Agent's Sidebar row says it. */
export function agentFailureLabel(failure: AgentFailure): string {
  return agentFailureSentences(failure).join("");
}
