/**
 * 横の質問 (`/btw`, `model/aside.ts`), drawn: a pane among the subagents'
 * (`SubagentPanes.tsx`), beside the conversation or filling its place, with
 * the questions and their answers and a field for the next one.
 *
 * It is there while the person has it open. What they asked stays in the
 * conversation's state either way (`Transcript.asides`), and a line under the
 * composer (`asideRow`) leads back to it. A question an Agent asked opens
 * nothing: its line says it is there.
 */

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { Aside, AsideTools } from "../../model/aside";
import type { DraftPart } from "../../model/draft";
import type { EntryId, Transcript } from "../../model/conversation";
import type { Usage } from "../../model/usage";
import { tokenCount } from "../../model/amounts";
import { Empty, Waiting } from "../components/shell/SurfaceState";
import { workMark } from "../components/StatusMark";
import type { BackgroundRow } from "./BackgroundTasks";
import { CopyButton } from "./CopyButton";
import { useConversationActions } from "./ConversationContext";
import { useFollowScroll } from "./followScroll";
import { useFreshEntries } from "./freshEntries";
import { Markdown } from "./Markdown";
import { useSourceNow } from "./sourceClock";
import { MessageField } from "./SubagentMessage";
import type { SidePane } from "./subagentLayout";

/** What the pane is called wherever it is named. */
export const ASIDES_NAME = "横の質問";

const ASIDE: DraftPart = { kind: "aside" };

/** The pane's place among the subagents: no entry of a transcript has it. */
export const ASIDES_PANE = "devhub:asides" as EntryId;

const TOOLS_WORD: Readonly<Record<AsideTools, string>> = {
  none: "ツールなし",
  read: "読み取りのみ",
};

/** A question and its answer as they are quoted into the composer. */
export function quotedAside(aside: Aside): string {
  const said =
    aside.outcome?.kind === "answered" ? `\n\n${aside.outcome.answer}` : "";
  return `${ASIDES_NAME}: ${aside.question}${said}`
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}

/** The questions' line under the composer, which opens their pane; none before the first. */
export function asideRow(asides: readonly Aside[]): BackgroundRow | undefined {
  const last = asides.at(-1);
  if (last === undefined) return undefined;
  const open = asides.find((each) => each.outcome === undefined);
  return {
    id: ASIDES_PANE,
    title: `${ASIDES_NAME}: ${(open ?? last).question}`,
    kind: open === undefined ? `${asides.length} 件` : "回答中",
    phase: open === undefined ? "done" : "running",
    mark: workMark(open === undefined ? "succeeded" : "running"),
    since: open?.at,
    call: ASIDES_PANE,
  };
}

/** The pane as `SubagentPanes` places it, for as long as the person has it open. */
export function useSidePane(
  transcript: Transcript,
  {
    ask,
    quote,
  }: {
    /** Absent: nobody is there to ask any more. */
    readonly ask: ((question: string) => Promise<void>) | undefined;
    readonly quote: ((words: string) => void) | undefined;
  },
): {
  readonly pane: SidePane | undefined;
  readonly setOpen: (open: boolean) => void;
} {
  const [open, setOpen] = useState(false);
  const { asides, usage } = transcript;
  const tools = transcript.session.aside?.tools;
  const pane = useMemo((): SidePane | undefined => {
    if (!open) return undefined;
    const answering = asides.some((each) => each.outcome === undefined);
    return {
      kind: "aside",
      id: ASIDES_PANE,
      spawns: { label: ASIDES_NAME, state: answering ? "running" : "idle" },
      tag: tools === undefined ? undefined : TOOLS_WORD[tools],
      acts: asides.length === 0 || ask === undefined ? null : <ClearAsides />,
      close: () => setOpen(false),
      body: (hidden) => (
        <SideQuestions
          asides={asides}
          usage={usage}
          hidden={hidden}
          ask={ask}
          quote={quote}
        />
      ),
    };
  }, [open, asides, usage, tools, ask, quote]);
  return { pane, setOpen };
}

function ClearAsides() {
  const { clearAsides, reportFailure } = useConversationActions();
  return (
    <button
      type="button"
      className="mac-button"
      data-size="small"
      data-kind="quiet"
      title="横の質問と答えをすべて消す"
      onClick={(event) => {
        event.stopPropagation();
        void clearAsides().catch(reportFailure);
      }}
    >
      履歴を消す
    </button>
  );
}

function SideQuestions({
  asides,
  usage,
  hidden,
  ask,
  quote,
}: {
  readonly asides: readonly Aside[];
  readonly usage: Usage | undefined;
  /** The conversation is not on view, or the pane is folded. */
  readonly hidden: boolean;
  readonly ask: ((question: string) => Promise<void>) | undefined;
  readonly quote: ((words: string) => void) | undefined;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const arrivals = useFreshEntries(content, asides);
  const { jumpToLatest } = useFollowScroll({
    scroller,
    content,
    hidden,
    revision: asides,
    arrivals,
  });
  const answering = asides.find((each) => each.outcome === undefined)?.id;
  const send = useCallback(
    (question: string) => {
      jumpToLatest();
      return ask!(question);
    },
    [ask, jumpToLatest],
  );
  return (
    <>
      <div className="conversation-scroll" ref={scroller} hidden={hidden}>
        {asides.length === 0 ? (
          <Empty
            glyph={null}
            message="この会話について、作業を止めずに質問できます。質問と答えは会話に残りません。"
          />
        ) : null}
        <div className="conversation-follow">
          <div
            className="conversation-transcript conversation-selectable"
            ref={content}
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
          </div>
        </div>
      </div>
      {hidden || ask === undefined ? null : (
        <>
          <ColdCache usage={usage} />
          <MessageField
            label={ASIDES_NAME}
            placeholder="横の質問"
            sendLabel="質問する"
            tip="この会話について質問"
            part={ASIDE}
            send={send}
          />
        </>
      )}
    </>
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

/** What stands under a question. Another key once it is there, so it arrives. */
function Answer({
  aside,
  waits,
  quote,
}: {
  readonly aside: Aside;
  /** Another question is being answered before it. */
  readonly waits: boolean;
  readonly quote: ((words: string) => void) | undefined;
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
        <div className="conversation-notice" data-level="error" role="alert">
          <span
            className="conversation-notice-mark mac-severity mac-severity-error"
            aria-hidden="true"
          />
          <div className="conversation-notice-body">
            <div className="conversation-notice-text">{outcome.reason}</div>
          </div>
        </div>
      ) : (
        <div className="conversation-assistant">
          <Markdown source={outcome.answer} streaming={false} />
          <div className="conversation-message-actions">
            <CopyButton text={outcome.answer} label="回答をコピー" />
            {quote === undefined ? null : (
              <button
                type="button"
                className="mac-button"
                data-size="small"
                data-kind="quiet"
                title="質問と答えを、送らずに入力欄へ引用"
                onClick={() => quote(quotedAside(aside))}
              >
                メインに引用
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Said before asking, once the cache the answer would read has gone cold. */
function ColdCache({ usage }: { readonly usage: Usage | undefined }) {
  const cache = usage?.promptCache;
  const now = useSourceNow(cache?.expiresAt !== undefined);
  if (
    cache?.expiresAt === undefined ||
    cache.recacheTokens === undefined ||
    now < cache.expiresAt
  )
    return null;
  return (
    <p className="mac-caption conversation-aside-cold">
      キャッシュが冷えています。次の質問は約 {tokenCount(cache.recacheTokens)}{" "}
      トークンを読み直します。
    </p>
  );
}
