/**
 * How a question looks: its words, its options as rows, and the preview of
 * the one pointed at. The same on the card that asks it (`QuestionForm.tsx`)
 * and in the record of the answered call (`QuestionRecord.tsx`); an
 * elicitation's choices are the same rows (`ElicitationForm.tsx`).
 */

import type { Question, QuestionOption } from "../../model/conversation";
import { Markdown } from "./Markdown";
import { CheckIcon } from "./icons";
import { type ReactNode, useState } from "react";

/** Which of a request's questions one is, and how many it asks. */
export interface QuestionPosition {
  readonly index: number;
  readonly count: number;
}

/**
 * A preview's Markdown with each line's leading spaces kept. Markdown drops
 * the indentation of a paragraph's lines, which would pull an ASCII mockup's
 * columns out of line; outside a fenced block the spaces become no-break
 * spaces, which it keeps. A fenced block keeps its lines as they are anyway;
 * one in a list is indented as far as the list is, so a fence is looked for
 * at any depth, not as `model/markdownCode.ts` has it for a text's own.
 */
function keepIndentation(source: string): string {
  let fence: string | undefined;
  return source
    .split("\n")
    .map((line) => {
      const marker = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
      if (marker !== undefined) {
        if (fence === undefined) fence = marker;
        else if (marker.startsWith(fence)) fence = undefined;
        return line;
      }
      if (fence !== undefined) return line;
      return line.replace(/^ +/u, (spaces) => "\u00a0".repeat(spaces.length));
    })
    .join("\n");
}

/**
 * The preview of an option, in its monospace box: beside the options, on the
 * card and in the answered call's record.
 */
function OptionPreview({ option }: { readonly option: QuestionOption }) {
  return (
    <div
      className="conversation-well conversation-question-preview"
      role="region"
      aria-label={`プレビュー: ${option.label}`}
    >
      {option.preview === undefined ? (
        <p className="conversation-question-no-preview">プレビューなし</p>
      ) : (
        <Markdown source={keepIndentation(option.preview)} streaming={false} />
      )}
    </div>
  );
}

/** Whether a question lays its options out beside a preview: single-select, and some option has one. */
function previewed(question: Question): boolean {
  return (
    !question.multiSelect &&
    question.options.some((option) => option.preview !== undefined)
  );
}

/** At a row's start: a ring where one is taken, a box where several are, with a check once it is. */
export function PickedMark({ picked }: { readonly picked: boolean }) {
  return (
    <span className="conversation-question-mark" aria-hidden="true">
      {picked ? <CheckIcon /> : null}
    </span>
  );
}

/**
 * An option as the one row: its mark, its label, its description on a quiet
 * line under it, and at its end the digit that picks it (`digit`), drawn while
 * the keyboard is in its question (`requestKeys.ts`).
 * `control` is the card's radio or checkbox, there for the keyboard and
 * assistive technology; the answered record has none.
 */
export function OptionRow({
  label,
  description,
  picked,
  shown,
  point,
  control,
  multiple,
  digit,
}: Pick<QuestionOption, "label" | "description"> & {
  readonly multiple: boolean;
  readonly digit?: number | undefined;
  readonly picked: boolean;
  readonly shown: boolean;
  readonly point: (on: boolean) => void;
  readonly control?: ReactNode;
}) {
  const Row = control === undefined ? "div" : "label";
  return (
    <Row
      className="mac-list-row conversation-question-option"
      data-current={picked ? "" : undefined}
      data-picked={picked || undefined}
      data-shown={shown || undefined}
      data-kind={multiple ? "checkbox" : "radio"}
      data-key={digit}
      onMouseEnter={() => point(true)}
      onMouseLeave={() => point(false)}
    >
      {control}
      <PickedMark picked={picked} />
      <span className="conversation-question-text">
        <span className="conversation-question-label">{label}</span>
        {description === "" ? null : (
          <span
            className="conversation-question-description"
            title={description}
          >
            {description}
          </span>
        )}
      </span>
    </Row>
  );
}

/**
 * A question's header as a small caption over its words, its options as a
 * list, and — when it is laid out beside a preview — the preview of the
 * option pointed at, else `resting`'s, as the CLI shows it.
 */
export function QuestionLayout({
  question,
  resting,
  rows,
  after,
  Frame,
  position,
}: {
  readonly question: Question;
  readonly resting: string | undefined;
  readonly rows: (
    shown: (label: string) => boolean,
    point: (label: string, on: boolean) => void,
  ) => ReactNode;
  readonly after?: ReactNode;
  readonly Frame: "fieldset" | "div";
  readonly position?: QuestionPosition;
}) {
  const [pointed, setPointed] = useState<string | undefined>(undefined);
  const beside = previewed(question);
  const shownLabel = pointed ?? resting ?? question.options[0]?.label;
  const shown = question.options.find((option) => option.label === shownLabel);
  const Header = Frame === "fieldset" ? "legend" : "div";
  return (
    <Frame className="conversation-question">
      {question.header === "" && position === undefined ? null : (
        <div className="conversation-question-top">
          {question.header === "" ? null : (
            <Header className="mac-badge conversation-question-header">
              {question.header}
            </Header>
          )}
          {position === undefined || position.count < 2 ? null : (
            <span className="conversation-question-step">
              {position.index + 1} / {position.count}
            </span>
          )}
        </div>
      )}
      <p className="conversation-question-words">{question.text}</p>
      <div
        className="conversation-question-body"
        data-previewed={beside || undefined}
      >
        <div className="conversation-question-options">
          {rows(
            (label) => beside && label === shown?.label,
            (label, on) =>
              setPointed((was) =>
                on ? label : was === label ? undefined : was,
              ),
          )}
          {after}
        </div>
        {beside && shown !== undefined ? (
          <OptionPreview option={shown} />
        ) : null}
      </div>
    </Frame>
  );
}
