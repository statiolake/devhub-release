/**
 * The leader's memory as the person reads and edits it (`docs/orchestrator.md`,
 * "The leader's memory"), the way Claude Code's `/memory` opens its file:
 * plain text, one lesson a line. 「リーダーの記憶…」 on the command line
 * shows the Orchestrator screen and opens this at the board's top, in the
 * request composer's box (`OrchestratorRequest.tsx`): `field:submit` (or its
 * button) saves, Esc closes. Deleting a line forgets it; editing one
 * rewrites it. The text is the board's (`OrchestratorBoardWire.memory`) as
 * it stood when it opened; a save made on a list that changed meanwhile is
 * refused by main, in words shown here. The last lesson reading that
 * failed (`memory.failure`) is one line under the hint, as the board has
 * it now, until a later reading succeeds.
 */

import { BusyGlyph } from "../components/BusyGlyph";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { shellBridge } from "../window/bridge";
import { submitsField, submitKeys } from "../../editor/page/personKeymap";
import { Answers } from "../components/shell/Answers";
import { clockTime } from "../../model/clockTime";
import type { OrchestratorBoardWire } from "../../ipc/contract";

export function MemoryEditor({
  memory,
  onClose,
}: {
  /** The board's memory now: what opening reads. */
  readonly memory: OrchestratorBoardWire["memory"];
  /** Closed: the keys go back to the board. */
  readonly onClose: () => void;
}) {
  const [opened, setOpened] = useState<
    { readonly digest: string } | undefined
  >();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const field = useRef<HTMLTextAreaElement>(null);
  const current = useRef(memory);
  current.current = memory;
  useEffect(() => {
    const subscribe = shellBridge().onOpenOrchestratorMemory;
    if (typeof subscribe !== "function") return undefined;
    return subscribe(() => {
      setText(current.current.text);
      setFailure(undefined);
      setOpened({ digest: current.current.digest });
    });
  }, []);
  useEffect(() => {
    if (opened !== undefined) field.current?.focus();
  }, [opened]);
  const close = () => {
    setOpened(undefined);
    setFailure(undefined);
    onClose();
  };
  const save = () => {
    if (opened === undefined || saving) return;
    setSaving(true);
    setFailure(undefined);
    shellBridge()
      .saveOrchestratorMemory(text, opened.digest)
      .then(() => {
        setSaving(false);
        close();
      })
      .catch((error: unknown) => {
        setSaving(false);
        setFailure(error instanceof Error ? error.message : String(error));
      });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (submitsField(event.nativeEvent)) {
      event.preventDefault();
      save();
    }
  };
  if (opened === undefined) return null;
  return (
    <div
      id="orchestrator-memory-editor"
      className="orchestrator-request-composer"
      role="dialog"
      aria-label="リーダーの記憶"
    >
      <p className="orchestrator-request-hint">
        {
          "リーダーの記憶。マスターの答えがリーダーの判断と食い違った件から学んだことを、1 行に 1 つ書きます。行を消すと忘れ、書き直すと置き換わります。保存すると、リーダーに今の記憶が渡ります。"
        }
      </p>
      {memory.failure === undefined ? null : (
        <p className="orchestrator-composer-error" role="status">
          {`前回の教訓の読み取りに失敗しました (${clockTime(memory.failure.at, Date.now())}、!${String(memory.failure.from)} の答え): ${memory.failure.reason}`}
        </p>
      )}
      <div className="mac-field-box conversation-composer-box orchestrator-request-box">
        <textarea
          ref={field}
          className="conversation-composer-input orchestrator-request-input"
          aria-label="リーダーの記憶"
          placeholder="(まだ何もありません)"
          rows={8}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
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
          {submitKeys()} で保存 · Esc で閉じる
        </span>
        <Answers
          by={{
            cancel: (
              <button
                type="button"
                className="mac-button"
                data-kind="quiet"
                onClick={close}
              >
                キャンセル
              </button>
            ),
            default: (
              <button
                type="button"
                className="mac-button"
                data-kind="primary"
                data-busy={saving ? "" : undefined}
                aria-busy={saving || undefined}
                disabled={saving}
                onClick={save}
              >
                <BusyGlyph>保存</BusyGlyph>
              </button>
            ),
          }}
        />
      </div>
    </div>
  );
}
