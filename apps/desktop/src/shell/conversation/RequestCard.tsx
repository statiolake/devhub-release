/**
 * A question the Agent is waiting on, drawn as a card (docs/agent-gui.md,
 * "Questions the Agent asks", "A permission", "A long command never pushes the
 * answers away").
 *
 * The card lays out what the request carries and nothing else. A card comes up
 * by itself, so it takes neither the keys nor a press meant for what was there
 * (`window/byItself.ts`).
 */

import { onOneLine } from "../../model/cutText";
import { withKeys } from "../../model/keyNotation";
import { shownPath } from "../../model/toolCallWords";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  PendingRequest,
  RequestAnswer,
  RequestChoice,
  RequestId,
} from "../../model/conversation";
import {
  useAgentCwd,
  useConversationActions,
  useRequestHandover,
} from "./ConversationContext";
import { FileDiffs } from "./DiffFile";
import { JsonView } from "./EntryParts";
import { ExternalLink, Markdown } from "./Markdown";
import { urlTransform } from "./render/markdownHast";
import { useMessageKeys } from "./messageKeys";
import { RequestEyebrow } from "./RequestEyebrow";
import { cardHome, useRequestKeys } from "./requestKeys";
import { placeShortcuts, submitKeys } from "../../editor/page/personKeymap";
import {
  answerDigit,
  answerKind,
  AnswerRow,
  answersByRole,
} from "../components/shell/Answers";
import { onceQuiet, usePressGuard } from "../window/byItself";
import { mayTakeFocus } from "../window/keyboard";
import { QuestionForm, rowCount } from "./QuestionForm";
import { ElicitationForm } from "./ElicitationForm";
import { usePartDraft } from "./partDraft";
import { brought } from "../../model/draft";

function RequestScroll({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="conversation-request-scroll"
      role="region"
      aria-label={label}
      tabIndex={0}
      data-request-scroll=""
    >
      {children}
    </div>
  );
}

/** How many characters of a long answer's label are shown before and after what is left out. */
const LABEL_HEAD = 48;
const LABEL_TAIL = 24;

/**
 * An answer's label as its button shows it: on one line, and when it is long
 * its start and its end, with the middle left out. `undefined` when the label
 * is shown as it is.
 */
export function shownLabel(label: string): string | undefined {
  const flat = onOneLine(label);
  const characters = [...flat];
  if (characters.length <= LABEL_HEAD + LABEL_TAIL + 3) {
    return flat === label ? undefined : flat;
  }
  return `${characters.slice(0, LABEL_HEAD).join("").trimEnd()} … ${characters
    .slice(-LABEL_TAIL)
    .join("")
    .trimStart()}`;
}

function ChoiceLabel({ label }: { readonly label: string }) {
  const shown = shownLabel(label);
  return (
    <span
      className="conversation-request-label"
      title={shown === undefined ? undefined : label}
    >
      {shown ?? label}
    </span>
  );
}

/** What a call acts on, to the letter. */
function Exactly({ text }: { readonly text: string }) {
  return (
    <pre className="conversation-request-command">
      <code>{text}</code>
    </pre>
  );
}

function Permission({
  subject,
  title,
  label,
  children,
}: {
  readonly subject: Extract<
    PendingRequest["subject"],
    { readonly kind: "tool" | "command" | "file-change" }
  >;
  /** The call's own title, for one whose act is not known. */
  readonly title?: string;
  /** What the band is called when no heading says it. */
  readonly label: string;
  readonly children: ReactNode;
}) {
  const agentCwd = useAgentCwd();
  const { heading, notes = [], reason } = subject;
  const where = subject.kind === "command" ? subject.cwd : undefined;
  return (
    <>
      {title === undefined ? null : (
        <code className="conversation-request-title">{title}</code>
      )}
      {heading === undefined ? null : (
        <div className="conversation-request-heading">{heading}</div>
      )}
      <RequestScroll label={heading ?? label}>{children}</RequestScroll>
      {where === undefined ? null : (
        <div className="conversation-request-cwd">場所: {where}</div>
      )}
      {notes.map((note) => {
        const said = `${note.text}${note.path === undefined ? "" : shownPath(note.path, agentCwd)}`;
        return (
          <div
            key={said}
            className="conversation-request-cwd"
            data-warning={note.warning || undefined}
          >
            {said}
          </div>
        );
      })}
      {reason ? <p className="conversation-request-reason">{reason}</p> : null}
    </>
  );
}

function Subject({ request }: { readonly request: PendingRequest }) {
  const { subject } = request;
  const cwd = useAgentCwd();
  switch (subject.kind) {
    case "tool": {
      const { target } = subject;
      return target === undefined ? (
        <Permission subject={subject} title={subject.title} label="入力">
          <JsonView value={subject.input} />
        </Permission>
      ) : (
        <Permission subject={subject} label={subject.title}>
          {target.as === "document" ? (
            <Markdown source={target.text} streaming={false} />
          ) : (
            <Exactly
              text={
                target.as === "path" ? shownPath(target.text, cwd) : target.text
              }
            />
          )}
        </Permission>
      );
    }
    case "command":
      return (
        <Permission subject={subject} label="コマンド">
          <Exactly text={subject.command} />
        </Permission>
      );
    case "file-change":
      return (
        <Permission subject={subject} label="変更">
          <FileDiffs files={subject.files} />
        </Permission>
      );
    case "question":
      // Its questions are the form below.
      return null;
    case "elicitation":
      // Its fields are the form below.
      return (
        <>
          <code className="conversation-request-title">{subject.server}</code>
          <p className="conversation-request-reason">{subject.message}</p>
          {subject.url === undefined ? null : (
            <p className="conversation-request-url">
              {/* An MCP server's address: held to the schemes an Agent's
                  Markdown may link (`urlTransform`); any other is its text. */}
              {urlTransform(subject.url) === "" ? (
                subject.url
              ) : (
                <ExternalLink href={subject.url}>{subject.url}</ExternalLink>
              )}
            </p>
          )}
        </>
      );
  }
}

/** How a card's request is answered, by its form as by its choices. */
export interface Answering {
  /** An answer is on its way: another is not taken. */
  readonly busy: boolean;
  readonly send: (answer: RequestAnswer) => void;
}

/**
 * The card's answers in one row, numbered in order: the submit of its form
 * first, when it has one (`submit`, the form's element id and the word on its
 * button), then the adapter's choices.
 */
function Choices({
  requestId,
  submit,
  from,
  choices,
  busy,
  send,
}: {
  readonly requestId: RequestId;
  /**
   * The first digit that is an answer's: 1, or the one after a question's
   * rows, the most any question of the card has. Those are its rows' in the
   * question the keyboard is in, and the submit has the send key alone.
   */
  readonly from: number;
  readonly submit:
    | { readonly form: string; readonly label: string }
    | undefined;
  readonly choices: readonly RequestChoice[];
} & Answering) {
  const [writing, setWriting] = useState<RequestChoice | undefined>(undefined);
  const [text, setText] = useState("");
  /** Opened by the person, whose keys it then has; brought back, it has none. */
  const [opened, setOpened] = useState(false);
  usePartDraft(
    { kind: "reason", request: requestId },
    text,
    (kept, instead) => {
      setText(brought(kept, instead));
      if (kept !== "")
        setWriting((now) => now ?? choices.find((choice) => choice.takesText));
    },
  );
  const answer = () => {
    if (busy || writing === undefined) return;
    send({ kind: "choice", choiceId: writing.id, text });
  };
  const keys = useMessageKeys(answer);
  if (writing) {
    const label = shownLabel(writing.label) ?? writing.label;
    return (
      <form
        className="conversation-request-text"
        onSubmit={(event) => {
          event.preventDefault();
          answer();
        }}
      >
        <textarea
          data-draft=""
          className="mac-field"
          data-size="panel"
          aria-label={label}
          value={text}
          placeholder="理由（エージェントに伝わります）"
          data-card-home=""
          autoFocus={opened}
          onChange={(event) => setText(event.target.value)}
          {...keys}
        />
        <AnswerRow
          className="conversation-request-choices"
          by={{
            cancel: (
              <button
                type="button"
                className="mac-button conversation-request-choice"
                disabled={busy}
                onClick={(event) => {
                  // The card's again, before the field it was for goes.
                  event.currentTarget
                    .closest<HTMLElement>(".conversation-request")
                    ?.focus();
                  setWriting(undefined);
                }}
              >
                戻る
              </button>
            ),
            default: (
              <button
                type="submit"
                className="mac-button conversation-request-choice"
                data-tone={writing.tone}
                data-kind="primary"
                data-key={submitKeys()}
                title={withKeys(writing.label, submitKeys())}
                aria-keyshortcuts={placeShortcuts("field", "submit")}
                disabled={busy}
              >
                {/* Return is a new line here, as in every field the Agent is
                written to (`messageKeys.ts`). */}
                <span className="conversation-request-label">{label}</span>
              </button>
            ),
          }}
        />
      </form>
    );
  }
  const first = submit === undefined ? 0 : 1;
  /** The digit of the answer at `index`, while there is one. */
  const digitOf = (index: number): number | undefined =>
    answerDigit(from - 1 + index);
  // The digit that answers each is its place in the Agent's order, whatever its
  // place in the row.
  const submitButton =
    submit === undefined ? null : (
      <button
        type="submit"
        form={submit.form}
        className="mac-button conversation-request-choice"
        data-tone="allow"
        data-kind="primary"
        data-digit={from === 1 ? 1 : undefined}
        data-key={submitKeys()}
        aria-keyshortcuts={from === 1 ? "1" : undefined}
        title={withKeys(submit.label, submitKeys())}
        disabled={busy}
      >
        <span className="conversation-request-label">{submit.label}</span>
      </button>
    );
  const buttons = answersByRole(
    choices,
    (choice) => choice.tone === "deny",
    (choice, role, index) => {
      const digit = digitOf(from > 1 ? index - first : index);
      return (
        <button
          key={choice.id}
          type="button"
          className="mac-button conversation-request-choice"
          data-tone={choice.tone}
          data-kind={answerKind(role)}
          data-digit={digit}
          data-key={digit}
          aria-keyshortcuts={digit === undefined ? undefined : `${digit}`}
          title={
            digit === undefined ? undefined : `${choice.label}（${digit}）`
          }
          disabled={busy}
          onClick={() => {
            if (choice.takesText) {
              setOpened(true);
              setWriting(choice);
            } else
              send({ kind: "choice", choiceId: choice.id, text: undefined });
          }}
        >
          <ChoiceLabel
            label={choice.takesText ? `${choice.label}…` : choice.label}
          />
        </button>
      );
    },
    first,
  );
  return (
    <AnswerRow
      className="conversation-request-choices"
      by={{
        ...buttons,
        default: submitButton ?? buttons.default,
      }}
    />
  );
}

/** The form a request is answered by filling in, and the word on its submit. */
function formOf(
  request: PendingRequest,
  id: string,
  answering: Answering,
): { readonly element: ReactNode; readonly submit: string } | undefined {
  const { subject } = request;
  switch (subject.kind) {
    case "question":
      return {
        element: (
          <QuestionForm
            id={id}
            requestId={request.id}
            questions={subject.questions}
            {...answering}
          />
        ),
        submit: "回答を送信",
      };
    case "elicitation":
      return {
        element: (
          <ElicitationForm id={id} fields={subject.fields} {...answering} />
        ),
        submit: "承認",
      };
    case "tool":
    case "command":
    case "file-change":
      return undefined;
  }
}

export function RequestCard({ request }: { readonly request: PendingRequest }) {
  const { answer, reportFailure } = useConversationActions();
  const keys = useRequestKeys();
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const handover = useRequestHandover();
  const send = (reply: RequestAnswer) => {
    // A control that is disabled drops the keyboard onto nothing. Answered
    // from the keyboard, the card keeps it while the answer is on its way, and
    // hands it on when it goes; answered with the pointer, the composer has it
    // at once, for the words typed meanwhile.
    const card = ref.current;
    if (
      card !== null &&
      handover.has(card) &&
      !(handover.pointed() && handover.write())
    )
      card.focus();
    setBusy(true);
    void answer(request.id, reply)
      .catch(reportFailure)
      .finally(() => setBusy(false));
  };
  const formId = useId();
  const form = formOf(request, formId, { busy, send });
  const guard = usePressGuard();
  useLayoutEffect(() => {
    const card = ref.current;
    if (card === null) return;
    // A composer the person is writing in gives way to a pane's failure
    // (`mayTakeFocus`), not to a question: `take` is asked too, and a keyboard
    // they have used since is not this card's.
    const wait = onceQuiet(() => {
      card.dataset["quiet"] = "";
      if (handover.take() && mayTakeFocus(card)) cardHome(card).focus();
    });
    return () => {
      wait();
      // Answered (or withdrawn) while it had the keyboard: the next card
      // that has been there a while has it, so 1–9 and Return answer on.
      // One that has only just come takes it as any does.
      if (!handover.has(card)) return;
      const next = [
        ...(handover
          .surface()
          ?.querySelectorAll<HTMLElement>(
            ".conversation-request[data-quiet]",
          ) ?? []),
      ].find((other) => other !== card && !card.contains(other));
      if (next === undefined) handover.letGo();
      else cardHome(next).focus();
    };
  }, [handover]);
  return (
    <div
      ref={ref}
      className="mac-card conversation-request"
      role="group"
      aria-label="エージェントが回答を待っている"
      data-request-id={request.id}
      tabIndex={-1}
      {...guard}
      onKeyDown={keys}
    >
      <RequestEyebrow>回答が必要</RequestEyebrow>
      <Subject request={request} />
      {form?.element}
      {form !== undefined || request.choices.length > 0 ? (
        <Choices
          requestId={request.id}
          submit={
            form === undefined
              ? undefined
              : { form: formId, label: form.submit }
          }
          from={
            request.subject.kind === "question"
              ? 1 + Math.max(...request.subject.questions.map(rowCount))
              : 1
          }
          choices={request.choices}
          busy={busy}
          send={send}
        />
      ) : null}
    </div>
  );
}
