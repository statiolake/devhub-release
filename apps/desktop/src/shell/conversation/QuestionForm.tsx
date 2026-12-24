/**
 * The form of a request that asks questions: what is picked and written for
 * each, and the answer they make.
 */

import type { Question, RequestAnswer } from "../../model/conversation";
import { questionsAnswer } from "../../model/questionAnswer";
import { type MessageKeys, useMessageKeys } from "./messageKeys";
import { useState } from "react";
import { draftOf } from "../../model/draft";
import { usePartDraft } from "./partDraft";
import { OptionRow, PickedMark, QuestionLayout } from "./QuestionOptions";

/** How many rows a question is answered in: its options, and the field for words of the person's own. */
export function rowCount(question: Question): number {
  return question.options.length + (question.allowsOther ? 1 : 0);
}

type Picked = Readonly<Record<string, readonly string[]>>;

/**
 * Whether what is written in Other counts. With one answer, Other is a choice
 * like the options: written in, it is the one chosen, and an option picked
 * after it is chosen instead.
 */
function otherCounts(
  question: Question,
  picked: readonly string[],
  other: string,
): boolean {
  return other.trim() !== "" && (question.multiSelect || picked.length === 0);
}

/**
 * One question on the card, to answer: its options, picked by a click or
 * from the keyboard, and a field for words of the person's own.
 */
function QuestionFields({
  question,
  picked,
  pick,
  other,
  setOther,
  requestId,
  bringOther,
  keys,
  position,
}: {
  readonly position: { readonly index: number; readonly count: number };
  readonly question: Question;
  readonly picked: readonly string[];
  readonly pick: (label: string, on: boolean) => void;
  readonly other: string;
  readonly setOther: (text: string) => void;
  readonly requestId: string;
  /** What was kept of `other` comes ahead of what it holds, or `instead` of it; it picks nothing. */
  readonly bringOther: (kept: string, instead: boolean) => void;
  readonly keys: MessageKeys<HTMLTextAreaElement>;
}) {
  // The words of the person's own are kept until the request is answered.
  usePartDraft(
    { kind: "answer", request: requestId, question: question.id },
    other,
    bringOther,
  );
  const [focused, setFocused] = useState<string | undefined>(undefined);
  /** Where the keyboard comes to in the card: its first question's first row. */
  const first = position.index === 0;
  const otherChosen = otherCounts(question, picked, other);
  return (
    <QuestionLayout
      Frame="fieldset"
      position={position}
      question={question}
      resting={focused ?? picked[0]}
      rows={(shown, point) =>
        question.options.map((option, at) => (
          <OptionRow
            key={option.label}
            label={option.label}
            description={option.description}
            multiple={question.multiSelect}
            digit={at < 9 ? at + 1 : undefined}
            picked={picked.includes(option.label)}
            shown={shown(option.label)}
            point={(on) => point(option.label, on)}
            control={
              <input
                className="conversation-question-control"
                type={question.multiSelect ? "checkbox" : "radio"}
                name={question.id}
                data-card-home={first && at === 0 ? "" : undefined}
                checked={picked.includes(option.label)}
                onChange={(event) => pick(option.label, event.target.checked)}
                onFocus={() => setFocused(option.label)}
                onBlur={() => setFocused(undefined)}
              />
            }
          />
        ))
      }
      after={
        question.allowsOther ? (
          <div
            className="mac-list-row mac-field-box conversation-question-other-row"
            data-current={otherChosen ? "" : undefined}
            data-filled={otherChosen ? true : undefined}
            data-kind={question.multiSelect ? "checkbox" : "radio"}
            data-key={
              question.options.length < 9
                ? question.options.length + 1
                : undefined
            }
          >
            <PickedMark picked={otherChosen} />
            <textarea
              data-draft=""
              className="conversation-question-other"
              aria-label={`${question.header}: その他`}
              placeholder="その他 — 回答を入力"
              rows={1}
              data-card-home={
                first && question.options.length === 0 ? "" : undefined
              }
              value={other}
              onChange={(event) => setOther(event.target.value)}
              onFocus={() => {
                if (other.trim() !== "") setOther(other);
              }}
              {...keys}
            />
          </div>
        ) : null
      }
    />
  );
}

export function QuestionForm({
  id,
  requestId,
  questions,
  busy,
  send,
}: {
  readonly id: string;
  readonly requestId: string;
  readonly questions: readonly Question[];
  readonly busy: boolean;
  readonly send: (answer: RequestAnswer) => void;
}) {
  const [picked, setPicked] = useState<Picked>({});
  const [other, setOther] = useState<Readonly<Record<string, string>>>({});
  const pick = (question: Question, label: string, on: boolean) => {
    setPicked((before) => {
      const current = before[question.id] ?? [];
      const next = question.multiSelect
        ? on
          ? [...current, label]
          : current.filter((item) => item !== label)
        : [label];
      return { ...before, [question.id]: next };
    });
  };
  const answer = () => {
    if (busy) return;
    const made = questionsAnswer(
      questions,
      Object.fromEntries(
        questions.map((question) => {
          const options = picked[question.id] ?? [];
          const words = other[question.id] ?? "";
          return [
            question.id,
            {
              options,
              words: otherCounts(question, options, words) ? words : undefined,
            },
          ];
        }),
      ),
    );
    if ("problem" in made)
      throw new Error(
        `the card holds no answer to ${made.question.id}: ${made.problem}`,
      );
    send(made.answer);
  };
  // One set for every question's Other: only one of them has the keyboard.
  const keys = useMessageKeys(answer);
  return (
    <form
      id={id}
      className="conversation-request-questions"
      onSubmit={(event) => {
        event.preventDefault();
        answer();
      }}
    >
      {questions.map((question, index) => (
        <QuestionFields
          key={question.id}
          position={{ index, count: questions.length }}
          question={question}
          picked={picked[question.id] ?? []}
          pick={(label, on) => pick(question, label, on)}
          requestId={requestId}
          other={other[question.id] ?? ""}
          bringOther={(kept, instead) =>
            setOther((now) => ({
              ...now,
              [question.id]: draftOf([
                kept,
                instead ? "" : (now[question.id] ?? ""),
              ]),
            }))
          }
          setOther={(text) => {
            setOther((before) => ({ ...before, [question.id]: text }));
            if (!question.multiSelect && text.trim() !== "") {
              setPicked((before) => ({ ...before, [question.id]: [] }));
            }
          }}
          keys={keys}
        />
      ))}
    </form>
  );
}
