/**
 * The Agent's answer in the transcript, and a plan's steps as a checklist.
 */

import { THINKING } from "./activity";
import type {
  AssistantBlock,
  AssistantEntry,
  EntryId,
  PlanStep,
  TranscriptEntry,
} from "../../model/conversation";
import { type EntryTree, NO_ENTRIES } from "./entryTree";
import { Markdown } from "./Markdown";
import { RemotePictures } from "./RemotePicture";
import { type Status, StatusMark } from "../components/StatusMark";
import { useAnswerCopies, useConversationActions } from "./ConversationContext";
import { useCallback } from "react";
import { CopyButton, COPY_ANSWER } from "./CopyButton";

/** What "Copy" on an answer copies: the Markdown of its pieces, block after block. */
export function answerSource(pieces: readonly AssistantEntry[]): string {
  return pieces
    .flatMap((piece) => piece.blocks)
    .flatMap((block) => (block.kind === "text" ? [block.markdown] : []))
    .join("\n\n");
}

/** Whether the block at `index` is still growing: only the last one can be. */
function isGrowing(entry: AssistantEntry, index: number): boolean {
  return entry.streaming && index === entry.blocks.length - 1;
}

/**
 * The finished Markdown drawn under `entry`, its subagents' answers
 * included: what is asked for ahead of a chunk's filling (`entryChunks.tsx`).
 */
export function markdownUnder(
  entry: TranscriptEntry,
  children: EntryTree["children"],
): string[] {
  const own =
    entry.kind === "assistant"
      ? entry.blocks.flatMap((block, index) =>
          block.kind === "text" && !isGrowing(entry, index)
            ? [block.markdown]
            : [],
        )
      : [];
  const under = children.get(entry.id) ?? NO_ENTRIES;
  return own.concat(under.flatMap((child) => markdownUnder(child, children)));
}

function BlockView({
  block,
  streaming,
}: {
  readonly block: AssistantBlock;
  readonly streaming: boolean;
}) {
  switch (block.kind) {
    case "text":
      return <Markdown source={block.markdown} streaming={streaming} />;
    case "thinking":
      // Claude withholds the thinking itself and sends the block with no
      // text (only its signature): a fold with nothing inside would be drawn
      // once per message, so there is nothing to draw.
      if (block.text === "") return null;
      return (
        <details className="conversation-thinking">
          <summary>
            {streaming ? THINKING : "思考"}
            <span className="mac-twisty" aria-hidden="true" />
          </summary>
          <div className="conversation-thinking-text">{block.text}</div>
        </details>
      );
    case "plan":
      return <PlanChecklist steps={block.steps} />;
  }
}

const STEP_LABELS: Readonly<Record<PlanStep["status"], string>> = {
  pending: "未着手",
  in_progress: "進行中",
  completed: "完了",
};

/** The status whose mark says how a step stands. */
const STEP_MARKS: Readonly<Record<PlanStep["status"], Status>> = {
  pending: "idle",
  in_progress: "working",
  completed: "done",
};

/** A plan as a checklist: each step with the mark that says how it stands. */
export function PlanChecklist({
  steps,
}: {
  readonly steps: readonly PlanStep[];
}) {
  return (
    <ul className="mac-card conversation-checklist">
      {steps.map((step, index) => (
        <li key={index} data-status={step.status}>
          <StatusMark
            status={STEP_MARKS[step.status]}
            word={STEP_LABELS[step.status]}
          />
          {step.text}
        </li>
      ))}
    </ul>
  );
}

/**
 * The copy of a whole answer, at the piece it ends with. Which piece that is
 * changes with every turn, for one answer or two: it is read here, so that
 * only this is drawn again at each, and no answer's Markdown is.
 */
function AnswerCopy({ id }: { readonly id: EntryId }) {
  const { writeClipboard } = useConversationActions();
  // Read at the click: the answer grows, and the button is not drawn again
  // for it.
  const { ends, source } = useAnswerCopies();
  const copyAnswer = useCallback(
    () => writeClipboard(source(id)),
    [writeClipboard, source, id],
  );
  return ends.has(id) ? (
    <div className="conversation-message-actions">
      <CopyButton copy={copyAnswer} label={COPY_ANSWER} />
    </div>
  ) : null;
}

export function AssistantView({ entry }: { readonly entry: AssistantEntry }) {
  // The actions are there from the answer's first block of text, empty as
  // it may still be. They take no room (`messages.css`): they stand
  // over the answer's trailing foot.
  return (
    <div
      className="conversation-assistant"
      data-streaming={entry.streaming || undefined}
    >
      <RemotePictures>
        {entry.blocks.map((block, index) => (
          <BlockView
            key={index}
            block={block}
            streaming={isGrowing(entry, index)}
          />
        ))}
      </RemotePictures>
      <AnswerCopy id={entry.id} />
    </div>
  );
}
