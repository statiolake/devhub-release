/**
 * The dialog (`docs/design-language.md`, "Dialog"): what DevHub stops to ask
 * that is not a choice from a list — a confirmation, or one line of typing.
 * 440 wide, hung under the title bar over a scrim.
 *
 * **A caller names each answer by its role, never by its place.** The
 * answer that goes on is `default`, a second one `alternative`, one that
 * destroys `destructive`; Cancel is the dialog's own. Where they stand is
 * `Answers`' to say, the same for every question.
 *
 * **Return takes the default answer; an answer that destroys is never
 * it.** With no `default` among the answers Return is Cancel, and the person
 * reaches the others with Tab or the pointer. Escape and a press on the
 * scrim are always Cancel. With a `field`, Return in it answers with what
 * was typed; in a field of several lines Return is a newline and
 * `field:submit` (⌘Return on the Mac, Ctrl+Enter off it) answers.
 *
 * **An answer can fail.** `onChoose` may return a promise: the answer's
 * button is busy until it settles, and a rejection worded for the person
 * (`spokenFailure`) opens the dialog again with what was typed and says the
 * failure in it. Any other rejection is DevHub's own, and is thrown on.
 *
 * **What is wrong is said where it is.** A field's `error` is drawn on the
 * field and under it; `problem` is why the dialog cannot be answered, said
 * in the note's place.
 *
 * The body is the one consequence of answering and nothing else; what each
 * answer does is its button's own name. At most two answers and a cancel:
 * more is a list, which is the picker.
 */

import { Answers } from "./Answers";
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
import { isImeComposing } from "../../accessibility/ime";
import { submitsField } from "../../../editor/page/personKeymap";
import { spokenFailure } from "../../failure";
import { useKeysOffPanes } from "../../window/keysOffPanes";

export interface DialogAnswer {
  readonly id: string;
  readonly label: string;
  /** Why it cannot be taken now; it is drawn, disabled, with this. */
  readonly unavailable?: string;
}

/**
 * The answers by role, at most two of them: more is a list, which is the
 * picker. `default` goes on, and is what Return takes; `alternative` is a
 * second way on; `destructive` destroys something, and Return never takes
 * it.
 */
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
  /**
   * The sentence under the title: the one consequence of answering, and
   * nothing else. The buttons' labels say what each does; there is no list
   * of the answers in a dialog.
   */
  readonly question?: ReactNode;
  /** What the consequence touches (a list of what closes), under it. */
  readonly note?: ReactNode;
  /**
   * Why it cannot be answered (its subject is gone): an alert, in the
   * note's place. A failed answer's words are drawn the same way.
   */
  readonly problem?: string;
  /**
   * More of the dialog's own, between the question and the buttons
   * (checkbox rows). `focus: "content"` when it takes the first focus
   * itself; otherwise the default button or the field has it.
   */
  readonly children?: ReactNode;
  readonly focus?: "content";
  /** Room for content wider than a sentence: a list, a message to review. */
  readonly size?: "wide";
  /** At most two answers and a cancel, each by its role. */
  readonly answers: DialogAnswers;
  /** Cancel's name, where the question has a sharper one. */
  readonly cancel?: { readonly label?: string };
  /**
   * Typing: the default answer answers with what is in it (`onChoose`'s
   * `text`). One line, where Return answers; or `multiline`, where Return
   * is a newline and `field:submit` answers.
   */
  readonly field?: {
    readonly label: string;
    readonly initial?: string;
    readonly placeholder?: string;
    readonly secret?: boolean;
    readonly multiline?: boolean;
    /** Nothing typed is no answer: the answers wait for text. */
    readonly required?: boolean;
    /** What is wrong with what was typed, drawn on the field and under it. */
    readonly error?: string;
  };
  /**
   * The answer taken. A promise keeps the dialog up, busy, until it
   * settles; one that rejects with a failure worded for the person opens it
   * again and says so.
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
  // What the answer taken met, in its raiser's words for the person.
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
  // Nothing to answer with is nothing to type.
  const answerable = given.some((one) => one.unavailable === undefined);
  // What Return takes: the default answer, or Cancel where there is none.
  const fallback = answers.default?.id ?? CANCEL;
  const home = useInitialFocus<HTMLElement>((element) => {
    // A name is typed over; a message of several lines is amended.
    if (element instanceof HTMLInputElement) element.select();
    else if (element instanceof HTMLTextAreaElement)
      element.setSelectionRange(element.value.length, element.value.length);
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
      // Open again, with what was typed. A refusal worded for the person
      // is said here; anything else is DevHub's to report, at the root.
      setTaken(undefined);
      const spoken = spokenFailure(error);
      if (!spoken) throw error;
      setFailure(
        spoken.detail == null
          ? spoken.summary
          : `${spoken.summary} ${spoken.detail}`,
      );
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeComposing(event.nativeEvent)) return;
    if (event.key === "Escape" || (event.key === "c" && event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (taken === undefined) onCancel();
      return;
    }
    const target = event.target as HTMLElement;
    // In a field of several lines Return is a newline, and `field:submit`
    // answers with what was typed.
    if (target.tagName === "TEXTAREA" && submitsField(event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
      take(fallback);
      return;
    }
    if (event.key === "Enter" && target.tagName !== "TEXTAREA") {
      // Return on a button is that button, and a select opens on it;
      // anywhere else, the default (in the field: with what was typed).
      if (target.tagName === "BUTTON" || target.tagName === "SELECT") return;
      event.preventDefault();
      event.stopPropagation();
      take(fallback);
      return;
    }
    if (event.key === "Tab") {
      // The keys stay in the dialog.
      const stops = [
        ...(panel.current?.querySelectorAll<HTMLElement>(
          // A roving tabindex's other members (`-1`) are no stop.
          'input:not(:disabled):not([tabindex="-1"]), textarea, select, button:not(:disabled), [tabindex="0"]',
        ) ?? []),
      ];
      if (stops.length === 0) return;
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const next =
        stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length];
      event.preventDefault();
      next?.focus();
    }
  };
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
      // An answer that destroys is the error's colour wherever it stands;
      // the default one, otherwise, is the primary.
      data-kind={
        more.destructive === true
          ? "destructive"
          : id === fallback
            ? "primary"
            : undefined
      }
      data-destructive={more.destructive === true ? "" : undefined}
      data-busy={taken === id ? "" : undefined}
      aria-busy={taken === id || undefined}
      disabled={
        more.unavailable !== undefined ||
        taken !== undefined ||
        (id !== CANCEL && empty)
      }
      title={more.unavailable}
      {...(id === fallback && field === undefined && focus === undefined
        ? {
            ref: home as React.RefObject<HTMLButtonElement>,
            "data-focus-home": "",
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
  return createPortal(
    <div
      className="mac-dialog-scrim"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          if (taken === undefined) onCancel();
        }
      }}
    >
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
            data-focus-home=""
            aria-label={field.label}
            aria-invalid={field.error === undefined ? undefined : true}
            aria-describedby={field.error === undefined ? undefined : errorId}
            placeholder={field.placeholder}
            spellCheck={false}
            value={text}
            readOnly={taken !== undefined || !answerable}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        ) : (
          <input
            ref={home as React.RefObject<HTMLInputElement>}
            className="mac-field mac-dialog-field"
            data-focus-home=""
            type={field.secret === true ? "password" : "text"}
            aria-label={field.label}
            aria-invalid={field.error === undefined ? undefined : true}
            aria-describedby={field.error === undefined ? undefined : errorId}
            placeholder={field.placeholder}
            spellCheck={false}
            autoComplete="off"
            value={text}
            readOnly={taken !== undefined || !answerable}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        )}
        {field?.error === undefined ? null : (
          <p
            id={errorId}
            className="mac-field-note"
            data-tone="error"
            role="alert"
          >
            {field.error}
          </p>
        )}
        {children}

        {/* One line either way: why it cannot go, or did not, in the
            place of what would have been said while it could. */}
        {(failure ?? problem) !== undefined ? (
          <p className="mac-field-note" data-tone="error" role="alert">
            {failure ?? problem}
          </p>
        ) : note === undefined || note === null ? null : (
          <div className="mac-dialog-note" role="status">
            {note}
          </div>
        )}
        <Answers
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
