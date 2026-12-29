/**
 * A question of DevHub's about a secret, drawn as a card in the
 * conversation of the Agent that asked (`AgentWire.credentialQuestions`;
 * `main/secrets/credentials.ts`, "The questions"): may this login be
 * filled, this command be run with a secret, this key be used for ssh,
 * and, for ssh, what the password is.
 *
 * It is DevHub's question and not the Agent's (no `PendingRequest`): the
 * Agent cannot read or answer it, a leader cannot, and what the person
 * types here (a password, masked) goes to main with the answer and
 * nowhere else. The card is drawn as a request's is, with the same parts
 * and keys (`requestKeys.ts`); Return in the field is the answer that takes
 * what is typed. It has the keyboard, in its field when there is one, as the
 * person arrives at the conversation, and never by itself, nor a press meant
 * for what was there (`window/byItself.ts`); once answered, the keyboard it
 * had is the composer's.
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

/** The questions about a secret that stand for this conversation's Agent, and how one is answered. */
export interface CredentialQuestionCards {
  readonly questions: readonly CredentialQuestionWire[];
  /** The person's answer; rejects when it did not reach the question. */
  readonly answer: (id: string, answer: CredentialAnswer) => Promise<unknown>;
  readonly reportFailure: (failure: unknown) => void;
}

/** What the pane that owns the conversation hands it; none by default. */
export const CredentialQuestions = createContext<
  CredentialQuestionCards | undefined
>(undefined);

/** The cards, after the Agent's own requests: nothing when none stands. */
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
          // Its controls are disabled now, which drops the keyboard onto nothing.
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
 * What is asked, the field and the answers: the card's inside, and the
 * same question on its task's page on the Orchestrator's board
 * (`agents/OrchestratorComposer.tsx`).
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
  /** The answer that takes what is typed cannot be given with nothing typed. */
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
            // Return in the field is the answer it is for.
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
