/**
 * The dialog (`docs/design-language.md`, "Dialog and questions"): what DevHub
 * stops to ask that is not a choice from a list, a confirmation or some typing.
 * Its answers are "The order of answers" there; Escape and a press on the scrim
 * are always Cancel.
 */

import { caretToEnd } from "../../fieldCaret";
import { useBackdropPress } from "./backdropPress";
import { FieldError } from "../FieldError";
import { busyMarks } from "../busyMarks";
import { keepsTabWithin } from "../../accessibility/tabStops";
import { AnswerRow } from "./Answers";
import { answerKey } from "./answerKey";
import { BusyGlyph } from "../BusyGlyph";
import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useFloatHost } from "./floatHost";
import { useInitialFocus } from "../../picker/initialFocus";
import { isImeComposing } from "../../../model/ime";
import { placeCommandOf } from "../../../editor/page/personKeymap";
import { failureWords, spokenFailure } from "../../failure";
import { useKeysOffPanes } from "../../window/keysOffPanes";

export interface DialogAnswer {
  readonly id: string;
  readonly label: string;
  /** Why it cannot be taken now; it is drawn, disabled, with this. */
  readonly unavailable?: string;
}

export type DialogAnswers =
  | {
      readonly default?: DialogAnswer;
      readonly alternative?: DialogAnswer;
      readonly destructive?: never;
    }
  | {
      readonly default?: DialogAnswer;
      readonly alternative?: never;
      readonly destructive?: DialogAnswer;
    }
  | {
      readonly default?: never;
      readonly alternative?: DialogAnswer;
      readonly destructive?: DialogAnswer;
    };

export interface DialogProps {
  readonly title: string;
  /** The one consequence of answering, and nothing else. */
  readonly question?: ReactNode;
  /** What the consequence touches (a list of what closes), under it. */
  readonly note?: ReactNode;
  /** Why it cannot be answered (its subject is gone), in the note's place. */
  readonly problem?: string;
  /**
   * More of the dialog's own (checkbox rows). `focus: "content"` when it takes
   * the first focus itself; otherwise the default button or the field has it.
   */
  readonly children?: ReactNode;
  readonly focus?: "content";
  /** Room for content wider than a sentence: a list, a message to review. */
  readonly size?: "wide";
  readonly answers: DialogAnswers;
  /** Cancel's name, where the question has a sharper one. */
  readonly cancel?: { readonly label?: string };
  /**
   * `onChoose`'s `text` is what is in it. In one line Return answers; in one of
   * several (`multiline`) Return is a newline and `field:submit` answers.
   */
  readonly field?: {
    readonly label: string;
    readonly initial?: string;
    readonly placeholder?: string;
    readonly secret?: boolean;
    readonly multiline?: boolean;
    /** Nothing typed is no answer: the answers wait for text. */
    readonly required?: boolean;
    readonly error?: string;
  };
  /**
   * The answer taken. A promise keeps the dialog up, the answer's button busy,
   * until it settles. A rejection worded for the person (`spokenFailure`) opens
   * the dialog again with what was typed and says the failure in it; any other
   * is DevHub's own, and is thrown on.
   */
  readonly onChoose: (id: string, text: string) => void | Promise<void>;
  readonly onCancel: () => void;
}

const CANCEL = "devhub:dialog-cancel";

export function Dialog({
  title,
  question,
  note,
  problem,
  children,
  focus,
  size,
  answers,
  cancel,
  field,
  onChoose,
  onCancel,
}: DialogProps) {
  const host = useFloatHost();
  useKeysOffPanes();
  const headingId = useId();
  const questionId = useId();
  const [text, setText] = useState(field?.initial ?? "");
  // Answered: nothing is taken twice.
  const [taken, setTaken] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const errorId = useId();
  const empty = field?.required === true && text.trim() === "";
  const open = (answer: DialogAnswer) =>
    answer.unavailable === undefined && !empty;
  const given = [
    answers.default,
    answers.alternative,
    answers.destructive,
  ].filter((one) => one !== undefined);
  const answerable = given.some((one) => one.unavailable === undefined);
  const fixed = taken !== undefined || !answerable;
  const fallback = answers.default?.id ?? CANCEL;
  const home = useInitialFocus<HTMLElement>((element) => {
    // A name is typed over; a message of several lines is amended.
    if (element instanceof HTMLInputElement) element.select();
    else if (element instanceof HTMLTextAreaElement) caretToEnd(element);
  });
  const panel = useRef<HTMLElement>(null);
  const take = (id: string) => {
    if (taken !== undefined) return;
    if (id === CANCEL) {
      onCancel();
      return;
    }
    const answer = given.find((one) => one.id === id);
    if (answer === undefined || !open(answer)) return;
    setTaken(id);
    setFailure(undefined);
    const done = onChoose(id, text);
    if (!(done instanceof Promise)) return;
    void done.catch((error: unknown) => {
      setTaken(undefined);
      if (spokenFailure(error) === undefined) throw error;
      setFailure(failureWords(error));
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (isImeComposing(event.nativeEvent)) return;
    if (placeCommandOf("picker", event.nativeEvent) === "cancel") {
      event.preventDefault();
      event.stopPropagation();
      if (taken === undefined) onCancel();
      return;
    }
    const answers = answerKey(event.nativeEvent, event.target as Element);
    if (answers !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      if (answers === "answer") take(fallback);
      return;
    }
    keepsTabWithin(event);
  };
  const backdrop = useBackdropPress(() => {
    if (taken === undefined) onCancel();
  });
  const button = (
    id: string,
    label: string,
    more: { readonly unavailable?: string; readonly destructive?: boolean },
  ) => (
    <button
      key={id}
      type="button"
      className="mac-button"
      data-answer={id === CANCEL ? "cancel" : id}
      data-kind={
        more.destructive === true
          ? "destructive"
          : id === fallback
            ? "primary"
            : undefined
      }
      data-destructive={more.destructive === true ? "" : undefined}
      {...busyMarks(taken === id)}
      disabled={
        more.unavailable !== undefined ||
        // Refused, the keyboard is where the person was.
        (taken !== undefined && taken !== id) ||
        (id !== CANCEL && empty)
      }
      title={more.unavailable}
      {...(id === fallback && field === undefined && focus === undefined
        ? {
            ref: home as React.RefObject<HTMLButtonElement>,
          }
        : {})}
      onClick={() => {
        take(id);
      }}
    >
      <BusyGlyph>{label}</BusyGlyph>
    </button>
  );
  const answerButton = (
    answer: DialogAnswer | undefined,
    destructive = false,
  ) =>
    answer === undefined
      ? null
      : button(answer.id, answer.label, {
          ...(answer.unavailable === undefined
            ? {}
            : { unavailable: answer.unavailable }),
          destructive,
        });
  const refused =
    field?.error === undefined
      ? {}
      : { "aria-invalid": true, "aria-describedby": errorId };
  return createPortal(
    <div className="mac-dialog-scrim" role="presentation" {...backdrop}>
      <section
        ref={panel}
        className="mac-dialog mac"
        data-size={size}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={question === undefined ? undefined : questionId}
        onKeyDown={onKeyDown}
      >
        <h2 id={headingId} className="mac-dialog-title">
          {title}
        </h2>
        {question === undefined ? null : (
          <div id={questionId} className="mac-dialog-question">
            {question}
          </div>
        )}
        {field === undefined ? null : field.multiline === true ? (
          <textarea
            ref={home as React.RefObject<HTMLTextAreaElement>}
            className="mac-field mac-dialog-field"
            data-lines="many"
            aria-label={field.label}
            {...refused}
            placeholder={field.placeholder}
            spellCheck={false}
            value={text}
            readOnly={fixed}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        ) : (
          <input
            ref={home as React.RefObject<HTMLInputElement>}
            className="mac-field mac-dialog-field"
            type={field.secret === true ? "password" : "text"}
            aria-label={field.label}
            {...refused}
            placeholder={field.placeholder}
            spellCheck={false}
            autoComplete="off"
            value={text}
            readOnly={fixed}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        )}
        {field?.error === undefined ? null : (
          <FieldError id={errorId}>{field.error}</FieldError>
        )}
        {children}

        {(failure ?? problem) !== undefined ? (
          <FieldError>{failure ?? problem}</FieldError>
        ) : note === undefined || note === null ? null : (
          <div className="mac-dialog-note" role="status">
            {note}
          </div>
        )}
        <AnswerRow
          className="mac-dialog-actions"
          by={{
            default: answerButton(answers.default),
            alternative: answerButton(answers.alternative),
            destructive: answerButton(answers.destructive, true),
            cancel: button(CANCEL, cancel?.label ?? "キャンセル", {}),
          }}
        />
      </section>
    </div>,
    host,
  );
}
