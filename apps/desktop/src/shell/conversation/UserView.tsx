import { IconButton } from "../components/IconButton";
import { foldLabel } from "./Clip";
import {
  answerSaid,
  type AnswerEntry,
  type QuestionAnswer,
  type SendingMessage,
  type SentOrigin,
  type UserEntry,
} from "../../model/conversation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { sendingEntryId } from "./chunkElements";
import { Confirm } from "./Confirm";
import { CopyButton } from "./CopyButton";
import { REVEAL_EVENT } from "./findInTranscript";
import { ImageStrip } from "./EntryParts";
import {
  useConversationActions,
  useRewindMessage,
} from "./ConversationContext";
import { SkillText } from "./skillTokens";
import { RewindIcon } from "./icons";

const REWIND_HERE = "ここまで巻き戻す";

const COPY_MESSAGE = "メッセージをコピー";

/** What a message DevHub sent for the person says above it. */
const ORIGIN_NOTES: Readonly<Record<SentOrigin, string | undefined>> = {
  person: undefined,
  injection: "テンプレートから送信",
  command: "devhub コマンドで送信",
  review: "レビュータブから送信",
  extension: "拡張機能から送信",
  orchestrator: "Orchestrator から送信",
  event: "DevHub から送信: Orchestrator のイベント",
  "fork-summary": "DevHub から送信: 配信リーダーの要約",
  "browser-comments": "ブラウザから送信: ページへのコメント",
  "after-limit": "上限のリセット後に自動送信",
  "after-stop": "停止から再開したときに自動送信",
  "auto-compact": "Prompt cache が切れる前に Compact のため自動送信",
  group: "グループから送信",
  "person-words": "DevHub から送信: マスターの言葉",
  goal: "DevHub から送信: 目標",
  loop: "DevHub から送信: 繰り返し",
};

export function PersonBubble({
  origin,
  children,
}: {
  /** Where it came from, or the line to say over it (a group's addressees). */
  readonly origin: SentOrigin | { readonly note: string };
  /** What the bubble holds; none draws no bubble. */
  readonly children: ReactNode;
}) {
  const note = typeof origin === "string" ? ORIGIN_NOTES[origin] : origin.note;
  return (
    <>
      {note === undefined ? null : (
        <div className="conversation-user-origin">{note}</div>
      )}
      {children === null ? null : (
        <div className="conversation-user-text">{children}</div>
      )}
    </>
  );
}

export function answerText(entry: AnswerEntry): string {
  return entry.answers
    .map((answer) =>
      [
        answer.header === ""
          ? answer.question
          : `${answer.header}: ${answer.question}`,
        ...answerLines(answer),
      ].join("\n"),
    )
    .join("\n\n");
}

function answerLines(answer: QuestionAnswer): string[] {
  const { given, none, note } = answerSaid(answer);
  return [
    // Bare, it would read as an answer given.
    ...(none === undefined ? given.map((one) => one.text) : [`（${none}）`]),
    ...(note === undefined ? [] : [note]),
  ];
}

function AnswerGiven({ answer }: { readonly answer: QuestionAnswer }) {
  const { given, none, note } = answerSaid(answer);
  return (
    <>
      {none !== undefined ? (
        <div className="conversation-answer-empty">{none}</div>
      ) : (
        <ul className="conversation-answer-given">
          {given.map(({ text, written }) => (
            <li
              key={written ? "written" : `chosen:${text}`}
              data-written={written ? "" : undefined}
            >
              {text}
            </li>
          ))}
        </ul>
      )}
      {note === undefined ? null : (
        <div className="conversation-answer-notes">{note}</div>
      )}
    </>
  );
}

/**
 * Drawn as the person's own message (docs/agent-gui.md, "your answer is your
 * message").
 */
export function AnswerView({ entry }: { readonly entry: AnswerEntry }) {
  return (
    <div className="conversation-user" data-origin="person">
      <PersonBubble origin="person">
        {entry.answers.map((answer, index) => (
          <div key={index} className="conversation-answer">
            <div className="conversation-answer-question">
              {answer.header === "" ? null : (
                <span className="conversation-answer-header">
                  {answer.header}
                </span>
              )}
              {answer.question}
            </div>
            <AnswerGiven answer={answer} />
          </div>
        ))}
      </PersonBubble>
      <div className="conversation-message-actions">
        <CopyButton text={answerText(entry)} label="返信をコピー" />
      </div>
    </div>
  );
}

/**
 * Rewind is on each message the conversation can be taken back to before
 * (`rewindTargets`).
 */
export function UserView({ entry }: { readonly entry: UserEntry }) {
  if (entry.origin === "other") return <NotFromYouView entry={entry} />;
  return <PersonMessageView entry={entry} origin={entry.origin} />;
}

/** The lines of a message not from the person that show before it is folded. */
export const NOT_FROM_YOU_LINES = 8;

function NotFromYouView({ entry }: { readonly entry: UserEntry }) {
  const [unfolded, setUnfolded] = useState(false);
  const lines = entry.text.split("\n");
  const long = lines.length > NOT_FROM_YOU_LINES;
  const folded = long && !unfolded;
  // Folded, its lines past the fold are hidden, not left out, so the find bar
  // reaches them; a match there unfolds it.
  const text = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = text.current;
    if (!element) return;
    const reveal = () => setUnfolded(true);
    element.addEventListener(REVEAL_EVENT, reveal);
    return () => element.removeEventListener(REVEAL_EVENT, reveal);
  }, []);
  return (
    <div
      className="mac-card conversation-other"
      data-folded={folded || undefined}
    >
      <div className="conversation-other-label">
        エージェントへのメッセージ（あなたからではない）
      </div>
      {entry.text !== "" ? (
        <div ref={text} className="conversation-other-text" data-find-fold="">
          {lines.slice(0, NOT_FROM_YOU_LINES).join("\n")}
          {long ? (
            <span className="conversation-other-rest" hidden={folded}>
              {"\n" + lines.slice(NOT_FROM_YOU_LINES).join("\n")}
            </span>
          ) : null}
        </div>
      ) : null}
      <ImageStrip images={entry.images} />
      <div className="conversation-message-actions">
        {long ? (
          <button
            type="button"
            className="mac-button conversation-other-fold"
            data-kind="quiet"
            data-size="small"
            aria-expanded={!folded}
            onClick={() => setUnfolded(folded)}
          >
            {foldLabel(!folded)}
          </button>
        ) : null}
        <CopyButton text={entry.text} label={COPY_MESSAGE} />
      </div>
    </div>
  );
}

export const REWIND_NOTE =
  "このメッセージの前まで巻き戻しますか？ このメッセージ以降は会話から消え、その文面は入力欄に戻ります。エージェントが変更したファイルは元に戻りません。";

function PersonMessageView({
  entry,
  origin,
}: {
  readonly entry: UserEntry;
  readonly origin: SentOrigin;
}) {
  const { targets, rewind } = useRewindMessage();
  const { reportFailure } = useConversationActions();
  const [confirming, setConfirming] = useState(false);
  const rewindable = targets.has(entry.id);
  return (
    <div
      className="conversation-user"
      data-origin={origin}
      data-confirming={(confirming && rewindable) || undefined}
    >
      <PersonBubble origin={origin}>
        {entry.text !== "" ? <SkillText text={entry.text} /> : null}
      </PersonBubble>
      <ImageStrip images={entry.images} />
      {/* Rewind before Copy: the row stands at the right edge, so Copy,
          which is always there, keeps its place while Rewind comes and goes
          with the turn (`rewindTargets`). */}
      <div className="conversation-message-actions">
        {rewindable ? (
          <IconButton
            small
            className="conversation-rewind"
            label={REWIND_HERE}
            tip="会話をこのメッセージの前まで戻す"
            onPress={() => setConfirming(true)}
          >
            <RewindIcon />
          </IconButton>
        ) : null}
        <CopyButton text={entry.text} label={COPY_MESSAGE} />
      </div>
      {confirming && rewindable ? (
        <Confirm
          label={REWIND_HERE}
          note={REWIND_NOTE}
          act="巻き戻す"
          onAct={() => {
            setConfirming(false);
            void rewind(entry).catch(reportFailure);
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </div>
  );
}

/**
 * A message written to the Agent that its CLI has not taken yet, drawn where it
 * will land, and quieter until the CLI's echo puts the message itself there.
 */
export function SendingView({ message }: { readonly message: SendingMessage }) {
  return (
    <div
      className="conversation-entry"
      data-kind="user"
      data-sending=""
      data-entry-id={sendingEntryId(message.id)}
    >
      <div
        className="conversation-user"
        data-origin={message.origin}
        title="送信中…"
        aria-busy="true"
      >
        <PersonBubble origin={message.origin}>
          {message.text !== "" ? message.text : null}
        </PersonBubble>
        <ImageStrip images={message.images} />
        {/* The actions' row, empty and hidden: the room the echo's will take
            (`docs/motion.md` says why). */}
        <div className="conversation-message-actions" aria-hidden="true" />
      </div>
    </div>
  );
}
