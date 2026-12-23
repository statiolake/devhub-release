/**
 * The sheet at the Orchestrator board's top in which the person writes to
 * it: a request (`OrchestratorRequest.tsx`) and the leader's memory
 * (`OrchestratorMemoryEditor.tsx`). One hint, the conversation composer's
 * box, what failed, the keys and the two answers. `field:submit` (or its
 * button) answers, Esc closes. What is written, sent and said is the
 * caller's; the sheet draws it and hears the keys.
 */

import { displayKeys } from "../../model/keyNotation";
import { isImeComposing } from "../../model/ime";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { submitsField, submitKeys } from "../../editor/page/personKeymap";
import { BusyGlyph } from "../components/BusyGlyph";
import { Answers } from "../components/shell/Answers";
import { leavesBy } from "../components/shell/leavesBy";

export function OrchestratorSheet({
  id,
  opened,
  label,
  hint,
  note,
  field,
  text,
  onText,
  answer,
  failure,
  onClose,
}: {
  readonly id: string;
  /** The opening it stands for: another one takes the keys again. */
  readonly opened: unknown;
  /** The sheet's name. */
  readonly label: string;
  readonly hint: string;
  /** What else stands about it, under the hint. */
  readonly note?: ReactNode;
  readonly field: {
    readonly label: string;
    readonly placeholder: string;
    readonly rows: number;
  };
  readonly text: string;
  readonly onText: (text: string) => void;
  /** The way on: its name, whether it is under way, whether it can be taken. */
  readonly answer: {
    readonly label: string;
    readonly busy: boolean;
    readonly disabled: boolean;
    readonly run: () => void;
  };
  /** What the last answer met. */
  readonly failure: string | undefined;
  readonly onClose: () => void;
}): ReactNode {
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, [opened]);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event.nativeEvent)) return;
    if (leavesBy(event)) onClose();
    else if (submitsField(event.nativeEvent)) {
      event.preventDefault();
      answer.run();
    }
  };
  return (
    <div
      id={id}
      className="orchestrator-request-composer"
      role="dialog"
      aria-label={label}
    >
      <p className="orchestrator-request-hint">{hint}</p>
      {note}
      <div className="mac-field-box conversation-composer-box">
        <textarea
          data-draft=""
          ref={input}
          data-focus-home=""
          className="conversation-composer-input orchestrator-request-input"
          aria-label={field.label}
          placeholder={field.placeholder}
          rows={field.rows}
          value={text}
          onChange={(event) => {
            onText(event.target.value);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {failure === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          {failure}
        </p>
      )}
      <div className="orchestrator-request-actions">
        <span className="orchestrator-request-keys">
          {submitKeys()} で{answer.label} · {displayKeys("⎋")} で閉じる
        </span>
        <Answers
          by={{
            cancel: (
              <button
                type="button"
                className="mac-button"
                data-kind="quiet"
                onClick={onClose}
              >
                キャンセル
              </button>
            ),
            default: (
              <button
                type="button"
                className="mac-button"
                data-kind="primary"
                data-busy={answer.busy ? "" : undefined}
                aria-busy={answer.busy || undefined}
                disabled={answer.disabled}
                onClick={answer.run}
              >
                <BusyGlyph>{answer.label}</BusyGlyph>
              </button>
            ),
          }}
        />
      </div>
    </div>
  );
}
