/**
 * 横の質問 (`agent ask`, `model/aside.ts`), drawn: a pane among the subagents'
 * (`SubagentPanes.tsx`; docs/agent-gui.md says how it is used).
 *
 * It is there while the person has it open. What was asked stays in the
 * conversation's state either way (`Transcript.asides`).
 */

import { AskButton } from "../components/AskButton";
import { ASIDES_NAME, awaitsAnswer } from "../../model/aside";
import { quoted } from "../../model/markdownQuote";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Aside, AsideTools } from "../../model/aside";
import { entryId, type Transcript } from "../../model/conversation";
import { Empty, Waiting } from "../components/shell/SurfaceState";
import { workMark } from "../components/StatusMark";
import type { BackgroundRow } from "./BackgroundTasks";
import { CopyButton, COPY_ANSWER } from "./CopyButton";
import { QuoteButton } from "./QuoteButton";
import { useConversationActions } from "./ConversationContext";
import { FollowedTranscript, type TranscriptEnd } from "./FollowedTranscript";
import { Markdown } from "./Markdown";
import { Notice } from "./Notice";
import type { SidePane } from "./subagentLayout";

interface AsideActs {
  /** Nobody is there to take them away any more. */
  readonly over: boolean;
  /** Its answer, into the composer. */
  readonly quote: ((words: string) => void) | undefined;
}

/** The pane's place among the subagents: no entry of a transcript has it. */
export const ASIDES_PANE = entryId("devhub:asides");

const TOOLS_WORD: Readonly<Record<AsideTools, string>> = {
  none: "ツールなし",
  read: "読み取りのみ",
};

export function quotedAside(aside: Aside): string {
  const said =
    aside.outcome?.kind === "answered" ? `\n\n${aside.outcome.answer}` : "";
  return quoted(`${ASIDES_NAME}: ${aside.question}${said}`);
}

/** The questions' line under the composer, which opens their pane; none before the first. */
export function asideRow(asides: readonly Aside[]): BackgroundRow | undefined {
  const last = asides.at(-1);
  if (last === undefined) return undefined;
  const open = asides.find(awaitsAnswer);
  return {
    id: ASIDES_PANE,
    title: `${ASIDES_NAME}: ${(open ?? last).question}`,
    kind: open === undefined ? `${asides.length} 件` : "回答中",
    phase: open === undefined ? "done" : "running",
    mark: workMark(open === undefined ? "succeeded" : "running"),
    since: open?.at,
    callId: ASIDES_PANE,
  };
}

/** The pane as `SubagentPanes` places it, for as long as the person has it open. */
export function useSidePane(
  transcript: Transcript,
  { over, quote }: AsideActs,
): {
  readonly pane: SidePane | undefined;
  readonly setOpen: (open: boolean) => void;
} {
  const [open, setOpen] = useState(false);
  const { asides } = transcript;
  const tools = transcript.session.aside?.tools;
  const pane = useMemo((): SidePane | undefined => {
    if (!open) return undefined;
    const answering = asides.some(awaitsAnswer);
    return {
      kind: "aside",
      id: ASIDES_PANE,
      spawns: { label: ASIDES_NAME, state: answering ? "running" : "idle" },
      tag: tools === undefined ? undefined : TOOLS_WORD[tools],
      acts: asides.length === 0 || over ? null : <ClearAsides />,
      close: () => setOpen(false),
      body: (hidden) => (
        <SideQuestions asides={asides} hidden={hidden} quote={quote} />
      ),
    };
  }, [open, asides, tools, over, quote]);
  return { pane, setOpen };
}

function ClearAsides() {
  const { clearAsides, reportFailure } = useConversationActions();
  return (
    <AskButton
      data-size="small"
      data-kind="quiet"
      title={`${ASIDES_NAME}と答えをすべて消す`}
      ask={clearAsides}
      failed={reportFailure}
    >
      履歴を消す
    </AskButton>
  );
}

function SideQuestions({
  asides,
  hidden,
  quote,
}: Pick<Transcript, "asides"> &
  Pick<AsideActs, "quote"> & {
    /** The conversation is not on view, or the pane is folded. */
    readonly hidden: boolean;
  }) {
  const end = useRef<TranscriptEnd>(null);
  const answering = asides.find(awaitsAnswer)?.id;
  return (
    <FollowedTranscript
      end={end}
      revision={asides}
      hidden={hidden}
      empty={
        asides.length === 0 ? (
          <Empty glyph={null} message={`${ASIDES_NAME}はありません。`} />
        ) : null
      }
    >
      {asides.flatMap((aside) => [
        <Question key={aside.id} aside={aside} />,
        <Answer
          key={`${aside.id}:answer`}
          aside={aside}
          waits={aside.id !== answering}
          quote={quote}
        />,
      ])}
    </FollowedTranscript>
  );
}

function Question({ aside }: { readonly aside: Aside }) {
  return (
    <div
      className="conversation-entry"
      data-kind="user"
      data-entry-id={`aside:${aside.id}`}
    >
      <div className="conversation-user">
        {aside.by === undefined ? null : (
          <div className="conversation-user-origin">{aside.by} から</div>
        )}
        <div className="conversation-user-text">{aside.question}</div>
      </div>
    </div>
  );
}

/** Another key once it is there, so it arrives. */
function Answer({
  aside,
  waits,
  quote,
}: Pick<AsideActs, "quote"> & {
  readonly aside: Aside;
  /** Another question is being answered before it. */
  readonly waits: boolean;
}): ReactNode {
  const { outcome } = aside;
  if (outcome === undefined)
    return (
      <div className="conversation-activity-slot">
        <Waiting
          key={String(waits)}
          line
          label={waits ? "前の質問の回答を待っています…" : "回答中…"}
        />
      </div>
    );
  return (
    <div
      key="outcome"
      className="conversation-entry"
      data-kind={outcome.kind === "answered" ? "assistant" : "notice"}
      data-entry-id={`aside-answer:${aside.id}`}
    >
      {outcome.kind === "failed" ? (
        <Notice level="error" text={outcome.reason} />
      ) : (
        <div className="conversation-assistant">
          <Markdown source={outcome.answer} streaming={false} />
          <div className="conversation-message-actions">
            <CopyButton text={outcome.answer} label={COPY_ANSWER} />
            {quote === undefined ? null : (
              <QuoteButton onPress={() => quote(quotedAside(aside))} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
