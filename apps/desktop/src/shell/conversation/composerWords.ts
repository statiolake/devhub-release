/**
 * What the empty composer says of its Agent, and why it takes no input.
 */

import type { ConversationState } from "../../model/conversation";

/**
 * Why the composer takes no input right now, or `undefined` when it does:
 * only a conversation that takes no more input refuses it. While the Agent
 * cannot take a message yet, what is sent is held. The sentence is shown
 * where the placeholder would be.
 */
export function composerRefusal(state: ConversationState): string | undefined {
  return state.phase === "broken"
    ? BROKEN_REFUSALS[state.failure.code]
    : undefined;
}

/** What the empty composer says: why the Agent would hold a message now, if it would. */
export function composerPlaceholder(
  state: ConversationState,
  /** Its Agent's launch failed: it starts, and is sent this, once tried again. */
  launchFailed = false,
): string {
  switch (state.phase) {
    case "connecting":
      return launchFailed
        ? "起動していません。再試行して起動したら送信"
        : "エージェントに接続中… 準備ができたら送信";
    case "ready":
      return state.turn === "rewinding"
        ? "エージェントの準備中… 完了したら送信"
        : COMPOSER_PLACEHOLDER;
    case "broken":
      return BROKEN_REFUSALS[state.failure.code];
  }
}

/**
 * Said in the field, of the field: why it takes nothing. That the Agent failed
 * is said of the Agent, where it failed (`agentFailureSummary`).
 */
const BROKEN_REFUSALS = {
  protocol_mismatch:
    "この会話はこれ以上入力を受け付けません: エージェントの出力を読み込めませんでした。",
  not_signed_in:
    "エージェントの CLI に再サインインして再起動するまで、この会話は入力を受け付けません。",
  refused:
    "この会話はこれ以上入力を受け付けません: エージェントの CLI が起動を拒否しました。",
} as const;

/**
 * The empty field's one word. What the keys do is said where it is asked
 * for — Send's tooltip, the empty transcript, the `/` list itself — and not
 * in every empty field.
 */
export const COMPOSER_PLACEHOLDER = "エージェントにメッセージ…";
