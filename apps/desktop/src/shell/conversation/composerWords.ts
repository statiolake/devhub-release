import { CLI_REFUSED } from "../../model/agentFailureWords";
import type { ConversationState } from "../../model/conversation";

/**
 * Why the composer takes no input right now, or `undefined` when it does. While
 * the Agent cannot take a message yet, what is sent is held.
 */
export function composerRefusal(state: ConversationState): string | undefined {
  return state.kind === "broken"
    ? BROKEN_REFUSALS[state.failure.code]
    : undefined;
}

/** What the empty composer says: why the Agent would hold a message now, if it would. */
export function composerPlaceholder(
  state: ConversationState,
  launchFailed = false,
): string {
  switch (state.kind) {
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

const TAKES_NO_MORE = "この会話はこれ以上入力を受け付けません: ";

/**
 * Said in the field, of the field: why it takes nothing. That the Agent failed
 * is said of the Agent, where it failed (`agentFailureSummary`).
 */
const BROKEN_REFUSALS = {
  protocol_mismatch: `${TAKES_NO_MORE}エージェントの出力を読み込めませんでした。`,
  not_signed_in:
    "エージェントの CLI に再サインインして再起動するまで、この会話は入力を受け付けません。",
  refused: `${TAKES_NO_MORE}${CLI_REFUSED}`,
} as const;

/**
 * The empty field's one word. What the keys do is said where it is asked
 * for — Send's tooltip, the empty transcript, the `/` list itself — and not
 * in every empty field.
 */
export const COMPOSER_PLACEHOLDER = "エージェントにメッセージ…";
