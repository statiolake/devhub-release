/**
 * Asking once more, where the press was, before what cannot be taken back:
 * Rewind under its message, Stop under a background task. Its answers are
 * the one row of answers (`Answers`): the act destroys, so it is the error's
 * and never the default; Cancel is last, is the primary and has the
 * keyboard, so Return and Escape both give up
 * (`docs/design-language.md`, "The order of answers").
 *
 * The keyboard goes to it because the person's own press put it up, and
 * back to what they pressed as it goes.
 */

import { answerKey } from "../components/shell/answerKey";
import { useLayoutEffect, useRef } from "react";
import { Answers } from "../components/shell/Answers";

export function Confirm({
  label,
  note,
  act,
  onAct,
  onCancel,
}: {
  /** What is asked about, for assistive technology. */
  readonly label: string;
  /** The question, and what the act takes away. */
  readonly note: string;
  /** The act's button: its verb. */
  readonly act: string;
  readonly onAct: () => void;
  readonly onCancel: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const asked = box.current;
    const from = document.activeElement;
    cancel.current?.focus();
    return () => {
      if (
        from instanceof HTMLElement &&
        asked?.contains(document.activeElement) === true
      )
        from.focus();
    };
  }, []);
  return (
    <div
      ref={box}
      className="conversation-confirm"
      role="group"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // Given up; the turn is not interrupted by the same key.
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        } else if (
          answerKey(event.nativeEvent, event.target as Element) === "held"
        ) {
          // The Return that asked, still held, is no answer.
          event.preventDefault();
        }
      }}
    >
      <span className="conversation-confirm-note">{note}</span>
      <Answers
        by={{
          destructive: (
            <button
              type="button"
              className="mac-button"
              data-kind="destructive"
              data-size="small"
              onClick={onAct}
            >
              {act}
            </button>
          ),
          cancel: (
            <button
              ref={cancel}
              type="button"
              className="mac-button"
              data-kind="primary"
              data-size="small"
              onClick={onCancel}
            >
              キャンセル
            </button>
          ),
        }}
      />
    </div>
  );
}
