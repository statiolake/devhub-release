/**
 * What the Agent is doing while a turn runs, for the activity line, derived
 * from the Transcript alone. Before anything is written or called, the turn is
 * waiting for the model's first token, which reads as thinking. While DevHub
 * still reads the conversation's past (`isRestoring`) there is none: a turn it
 * shows running may be a past one.
 */

import {
  turnOf,
  isRunning,
  isTold,
  type Transcript,
} from "../../model/conversation";
import { ofThisTurn } from "../../model/conversationReadings";
import { agentStatusWord } from "../../model/agentStatus";

/** An Agent is thinking: beside its box, and over the thought itself. */
export const THINKING = "思考中…";

export type Activity =
  | { readonly phase: "thinking" }
  | { readonly phase: "responding" }
  | { readonly phase: "tool"; readonly tool: string }
  | { readonly phase: "asking" }
  | { readonly phase: "compacting" };

/**
 * The wait for what of a conversation is not on screen yet: its past, still
 * being read, or a part of it the view came to before it was drawn.
 */
export const READING_CONVERSATION = "会話を読み込み中…";

/**
 * The conversation's past is still to come, and will: DevHub is reading it,
 * or this page is (`partial`, `ConversationAttachment.partial`). A
 * conversation that broke takes no more of it, and says why itself.
 */
export function isRestoring(transcript: Transcript, partial: boolean): boolean {
  return (
    (transcript.restoring || partial) && transcript.state.kind !== "broken"
  );
}

export function deriveActivity(
  transcript: Transcript,
  partial: boolean,
): Activity | undefined {
  if (isRestoring(transcript, partial)) return undefined;
  const { state } = transcript;
  if (turnOf(state) !== "running") return undefined;
  if (transcript.requests.length > 0) return { phase: "asking" };
  if (transcript.compacting) return { phase: "compacting" };
  for (const entry of ofThisTurn(transcript)) {
    if (isTold(entry)) break;
    if (entry.kind === "assistant" && entry.streaming) {
      const last = entry.blocks[entry.blocks.length - 1];
      return { phase: last?.kind === "text" ? "responding" : "thinking" };
    }
    if (isRunning(entry)) {
      return { phase: "tool", tool: entry.tool };
    }
  }
  return { phase: "thinking" };
}

/**
 * A rough count of the tokens the Agent has produced since the person's last
 * message (characters over four), from the thinking and text it has streamed.
 */
export function estimateTokens(transcript: Transcript): number {
  let chars = 0;
  for (const entry of ofThisTurn(transcript)) {
    if (isTold(entry)) break;
    if (entry.kind !== "assistant") continue;
    for (const block of entry.blocks) {
      if (block.kind === "text") chars += block.markdown.length;
      else if (block.kind === "thinking") chars += block.text.length;
    }
  }
  return Math.round(chars / 4);
}

export function activityLabel(activity: Activity): string {
  switch (activity.phase) {
    case "thinking":
      return THINKING;
    case "responding":
      return "応答中…";
    case "tool":
      return `${activity.tool} を実行中…`;
    // The card says which of the two it is.
    case "asking":
      return agentStatusWord("waiting");
    case "compacting":
      return "Compact 中…";
  }
}
