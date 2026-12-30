/**
 * A question of DevHub's about a secret, drawn as a card in the conversation of
 * the Agent that asked (`main/secrets/credentials.ts`, "The questions").
 *
 * It is DevHub's question and not the Agent's (no `PendingRequest`): the Agent
 * cannot read or answer it, a leader cannot, and what the person types here (a
 * password, masked) goes to main with the answer and nowhere else. It never
 * takes the keyboard by itself, nor a press meant for what was there
 * (`window/byItself.ts`).
 *
 * The cards are handed to the conversation by the pane that owns it
 * (`CredentialQuestionCards`), since they come from the snapshot, not the
 * transcript.
 */

import type { CredentialAnswer } from "../../ipc/secretQuestions";
import { createContext, useContext, useRef, useState } from "react";
import type { CredentialQuestionWire } from "../../ipc/appShell";
import {
  answerDigit,
  answerKind,
  AnswerRow,
  answerRole,
  answersByRole,
} from "../components/shell/Answers";
import { answerKey } from "../components/shell/answerKey";
import { MaskedInput, useMasked } from "../components/MaskedInput";
import { useRequestHandover } from "./ConversationContext";
import { RequestEyebrow } from "./RequestEyebrow";
import { useRequestKeys } from "./requestKeys";
import { usePressGuard } from "../window/byItself";

export interface CredentialQuestionCards {
  readonly questions: readonly CredentialQuestionWire[];
  /** The person's answer; rejects when it did not reach the question. */
  readonly answer: (id: string, answer: CredentialAnswer) => Promise<unknown>;
  readonly reportFailure: (failure: unknown) => void;
}

export const CredentialQuestions = createContext<
  CredentialQuestionCards | undefined
>(undefined);

export function CredentialQuestionList() {
  const cards = useContext(CredentialQuestions);
  if (cards === undefined || cards.questions.length === 0) return null;
  return (
    <>
      {cards.questions.map((question) => (
        <div
          className="conversation-entry"
          data-kind="request"
          data-entry-id={`credential:${question.id}`}
          key={question.id}
        >
          <CredentialQuestionCard
            question={question}
            answer={cards.answer}
            reportFailure={cards.reportFailure}
          />
        </div>
      ))}
    </>
  );
}

interface CredentialQuestionProps
  extends Pick<CredentialQuestionCards, "answer" | "reportFailure"> {
  readonly question: CredentialQuestionWire;
}

export function CredentialQuestionCard({
  question,
  answer,
  reportFailure,
}: CredentialQuestionProps) {
  const keys = useRequestKeys();
  const handover = useRequestHandover();
  const card = useRef<HTMLDivElement>(null);
  const guard = usePressGuard();
  return (
    <div
      ref={card}
      className="mac-card conversation-request"
      role="group"
      aria-label="DevHub が回答を待っている"
      data-credential-question={question.id}
      tabIndex={-1}
      {...guard}
      onKeyDown={keys}
    >
      <RequestEyebrow>DevHub からの確認</RequestEyebrow>
      <CredentialQuestionForm
        question={question}
        answer={(id, given) => {
          // Its controls are disabled now (`RequestCard.tsx` says what that
          // does to the keyboard).
          if (card.current !== null && handover.has(card.current))
            handover.write();
          return answer(id, given);
        }}
        reportFailure={reportFailure}
      />
    </div>
  );
}

/**
 * What is asked, the field and the answers, with no card around them.
 */
export function CredentialQuestionForm({
  question,
  answer,
  reportFailure,
}: CredentialQuestionProps) {
  const [busy, setBusy] = useState(false);
  const masked = useMasked();
  const input = question.input;
  const send = (word: string) => {
    if (busy) return;
    setBusy(true);
    void answer(question.id, {
      word,
      ...(input?.row === word ? masked.typed : {}),
    })
      .catch(reportFailure)
      .finally(() => setBusy(false));
  };
  const empty = (word: string) => input?.row === word && masked.empty;
  const drawn = (
    row: CredentialQuestionWire["rows"][number],
    role: ReturnType<typeof answerRole>,
    index: number,
  ) => (
    <button
      key={row.word}
      type="button"
      className="mac-button conversation-request-choice"
      data-kind={answerKind(role)}
      data-digit={answerDigit(index)}
      data-key={answerDigit(index)}
      disabled={busy || empty(row.word)}
      onClick={() => send(row.word)}
    >
      <span className="conversation-request-label">{row.label}</span>
    </button>
  );
  return (
    <>
      <div className="conversation-request-heading">{question.title}</div>
      <p className="conversation-request-reason conversation-credential-words">
        {question.question}
      </p>
      {input === undefined ? null : (
        <MaskedInput
          field={input}
          masked={masked}
          disabled={busy}
          home
          onKeyDown={(event) => {
            const answers = answerKey(event.nativeEvent, event.currentTarget);
            if (answers === undefined) return;
            event.preventDefault();
            if (answers === "answer" && !masked.empty) send(input.row);
          }}
        />
      )}
      <AnswerRow
        className="conversation-request-choices"
        by={answersByRole(question.rows, (row) => row.refuses === true, drawn)}
      />
    </>
  );
}
