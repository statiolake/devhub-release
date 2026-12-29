/**
 * The sheet at the Orchestrator board's top in which the person writes to
 * it: a request (`OrchestratorRequest.tsx`) and the leader's memory
 * (`OrchestratorMemoryEditor.tsx`). One hint, the conversation composer's
 * box and keys, what failed, and the two answers: a form of some lines with
 * its answers by name, so not the composer itself (`MessageBox`), whose Send is
 * in the box. `field:submit` (or its
 * button) answers, Esc closes. What is written, sent and said is the
 * caller's; the sheet draws it and hears the keys.
 */

import { useMounted } from "../useMounted";
import { busyMarks } from "../components/busyMarks";
import { displayKeys } from "../../model/keyNotation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { failureWords } from "../failure";
import { useAgentsPart } from "./AgentsContext";
import { submitKeys } from "../../editor/page/personKeymap";
import { BusyGlyph } from "../components/BusyGlyph";
import { AnswerRow } from "../components/shell/Answers";
import { leavesBy } from "../components/shell/leavesBy";
import { useMessageKeys } from "../conversation/messageKeys";

/** An answer of the sheet's under way, or what the last one met. */
export interface SheetAnswer {
  readonly busy: boolean;
  readonly failure: string | undefined;
}

/**
 * The sheet's answers: one at a time. Taken, the draft is `over` and the
 * sheet closes; refused, it stays and says why. Put away meanwhile (Esc), it
 * is not there to say so: the window does, and the keyboard stays where the
 * person took it.
 */
export function useSheetAnswer(over: () => void, onClose: () => void) {
  const reportFailure = useAgentsPart("reportFailure");
  const [answer, setAnswer] = useState<SheetAnswer>(AT_REST);
  const open = useMounted();
  return {
    answer,
    /** What the last one met is no longer so. */
    clear: () => setAnswer(AT_REST),
    give: (asked: () => Promise<void>) => {
      if (answer.busy) return;
      setAnswer({ busy: true, failure: undefined });
      asked().then(
        () => {
          over();
          if (open.current) onClose();
        },
        (error: unknown) => {
          if (open.current)
            setAnswer({ busy: false, failure: failureWords(error) });
          else reportFailure(error);
        },
      );
    },
  };
}

const AT_REST: SheetAnswer = { busy: false, failure: undefined };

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
  const keys = useMessageKeys(answer.run, (event) => {
    if (leavesBy(event)) onClose();
  });
  return (
    <div
      id={id}
      className="mac-float orchestrator-request-composer"
      data-shape="panel"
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
          className="mac-field-grows conversation-composer-input orchestrator-request-input"
          aria-label={field.label}
          placeholder={field.placeholder}
          rows={field.rows}
          value={text}
          // What is on its way is what the sheet says.
          readOnly={answer.busy}
          onChange={(event) => {
            onText(event.target.value);
          }}
          {...keys}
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
        <AnswerRow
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
                {...busyMarks(answer.busy)}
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
